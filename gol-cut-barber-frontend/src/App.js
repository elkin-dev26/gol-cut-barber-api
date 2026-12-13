import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {  
  Scissors, Lock, Smartphone, CheckCircle,  
  Gift, Award, AlertTriangle, Server, Key, PlusSquare, MessageCircle, Edit3, DollarSign, Clock
} from 'lucide-react';
import { supabase, supabaseConfigured } from './supabaseClient';
import InstallApp from './components/InstallApp';
import DeveloperGlobalAccounts from './components/DeveloperGlobalAccounts';
import SubscriptionRenewalPanel from './components/SubscriptionRenewalPanel';
import SubscriptionPlanSelector, { defaultSubscriptionPlan } from './components/SubscriptionPlanSelector';
import RealtimeAppointmentAlerts from './components/RealtimeAppointmentAlerts';
import RoleGuide from './components/RoleGuide';
import {
  assignOrTransferDeveloperOwnership,
  assertPlatformBillingAllowed,
  checkDeveloperHeartbeat,
  createActivationCode,
  evaluateAutoSubscriptionLock,
  isDeveloperAccount,
  isPlatformNoticeForAudience,
  loadActivationCodeFinancials,
  loadDeveloperConfig,
  redeemActivationCode,
  updateDeveloperConfigFields,
  updateManualAccountLock
} from './platformDeveloperLogic';

const localAuthAllowed = !supabaseConfigured && process.env.NODE_ENV !== 'production';
const DAY_MS = 24 * 60 * 60 * 1000;
const SELF_MANAGEMENT_TRIAL_MS = 30 * DAY_MS;
const PROFILE_OVERRIDES_STORAGE_KEY = 'gol_cut_profile_overrides_v1';
const DEVELOPER_INSPECTION_SESSION_KEY = 'gol_cut_developer_inspection_session';
const TENANT_SELF_MANAGEMENT_STORAGE_KEY = 'gol_cut_tenant_self_management_permissions_v1';

const readProfileOverrides = () => {
  try {
    const stored = JSON.parse(localStorage.getItem(PROFILE_OVERRIDES_STORAGE_KEY) || '{}');
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  } catch {
    return {};
  }
};

const saveProfileOverride = (profileId, patch) => {
  if (!profileId) throw new Error('No se pudo identificar el perfil para guardar sus preferencias.');
  const overrides = readProfileOverrides();
  localStorage.setItem(PROFILE_OVERRIDES_STORAGE_KEY, JSON.stringify({
    ...overrides,
    [profileId]: { ...(overrides[profileId] || {}), ...patch }
  }));
};

const readTenantSelfManagementPermissions = () => {
  try {
    const stored = JSON.parse(localStorage.getItem(TENANT_SELF_MANAGEMENT_STORAGE_KEY) || '{}');
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  } catch {
    return {};
  }
};

const isUuid = value => (
  typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
);

const USER_PROFILE_BOOLEAN_FIELDS = new Set([
  'out_of_hours_paused',
  'show_chair_rent',
  'show_plan_info',
  'barber_self_management'
]);

export const normalizeUserProfileFields = fields => Object.entries(fields || {}).reduce((normalized, [key, value]) => {
  if (!USER_PROFILE_BOOLEAN_FIELDS.has(key)) {
    normalized[key] = value;
    return normalized;
  }
  const booleanValue = key === 'barber_self_management' && value && typeof value === 'object'
    ? value.enabled
    : value;
  normalized[key] = booleanValue === true || booleanValue === 1 || booleanValue === 'true';
  return normalized;
}, {});

export const SAAS_FEATURE_MODULES = [
  { key: 'quickTurn', label: 'Turno rápido / cobro sin cita', roles: ['barbershop', 'independent'], legacy: true },
  { key: 'adminAsBarber', label: 'Motiladas para administrador', roles: ['barbershop'], legacy: true },
  { key: 'dailyClosing', label: 'Cierre y liquidación del día', roles: ['barbershop'], legacy: true },
  { key: 'localCash', label: 'Caja local', roles: ['barbershop'], legacy: true },
  { key: 'outOfHoursActivity', label: 'Actividad de barberos fuera de horario', roles: ['barbershop'], legacy: true },
  { key: 'barberQuickTurns', label: 'Activar motiladas como barbero', roles: ['barbershop'], legacy: true },
  { key: 'barberIncentives', label: 'Incentivos para barberos y sillas', roles: ['barbershop'] },
  { key: 'servicePricing', label: 'Servicios y precios', roles: ['barbershop'] },
  { key: 'inventory', label: 'Inventario', roles: ['barbershop'] },
  { key: 'scheduleSettings', label: 'Ajustes y tiempos', roles: ['barbershop'] },
  { key: 'incomeConsolidation', label: 'Consolidar ganancias', roles: ['independent'] },
  { key: 'viewIncome', label: 'Ver mis ingresos', roles: ['independent'] },
  { key: 'previousMonthIncome', label: 'Consolidado del mes anterior', roles: ['independent'] },
  { key: 'totalAppointments', label: 'Atenciones totales / citas', roles: ['independent'] },
  { key: 'independentAgendaControl', label: 'Control de bloqueo de agenda', roles: ['independent'] },
  { key: 'shareBookingLink', label: 'Compartir enlace por WhatsApp o Instagram', roles: ['independent'] },
  { key: 'clientPortfolio', label: 'Cartera y notas de cliente', roles: ['independent'] },
  { key: 'savingsGoals', label: 'Metas y bolsillos de ahorro', roles: ['independent'] }
];

const SAAS_MODULE_STATES = ['active', 'locked', 'hidden'];

export const getSaasModuleState = (modules, key, fallback = 'hidden') => {
  const value = modules && typeof modules === 'object' ? modules[key] : undefined;
  if (value === true || value === 1 || value === 'true' || value === 'activo') return 'active';
  if (value === false || value === 0 || value === 'false' || value === 'oculto') return 'hidden';
  if (value === 'candado') return 'locked';
  return SAAS_MODULE_STATES.includes(value) ? value : fallback;
};

export const normalizeSaasModules = (modules, fallbackEnabled = true) => {
  const source = modules && typeof modules === 'object' && !Array.isArray(modules)
    ? modules
    : {};
  return SAAS_FEATURE_MODULES.reduce((normalized, { key, legacy }) => {
    const defaultState = legacy && fallbackEnabled ? 'active' : 'hidden';
    return {
      ...normalized,
      [key]: getSaasModuleState(source, key, defaultState)
    };
  }, source);
};

const getAccountSaasModules = account => {
  const modules = {
    ...(account?.app_settings?.saasMembership?.modules || {}),
    ...(account?.modules || {})
  };
  return normalizeSaasModules(modules, account?.uiMode !== 'basic');
};

const getSaasModulesForRole = role => SAAS_FEATURE_MODULES.filter(module => (
  module.roles.includes(role)
));

const getSaasProfileDefaults = (profile, role) => {
  const modules = getSaasModulesForRole(role).reduce((defaults, module) => ({
    ...defaults,
    [module.key]: profile === 'premium' || (profile === 'basic' && module.legacy)
      ? 'active'
      : 'hidden'
  }), {});
  return {
    profile,
    uiMode: profile === 'basic' ? 'basic' : 'full',
    modules: normalizeSaasModules(modules, false),
    suppliesEnabled: role === 'independent' && profile === 'premium'
  };
};

function SaasFeatureColumns({ role, modules, onChange, labelSuffix = '' }) {
  const isBarbershop = role === 'barbershop';
  const safeModules = normalizeSaasModules(modules, false);
  return (
    <div style={{ gridColumn: '1 / -1', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '8px' }}>
      <section aria-label={`Perfil Básico${labelSuffix ? ` ${labelSuffix}` : ''}`} style={{ padding: '9px', border: '1px solid #475569', borderRadius: '6px', color: '#cbd5e1', fontSize: '10px' }}>
        <strong style={{ display: 'block', color: '#93c5fd', marginBottom: '5px' }}>Perfil Básico</strong>
        {isBarbershop
          ? 'Atender citas, crear barberos y administrar sillas.'
          : 'Atender y gestionar las citas del perfil independiente.'}
      </section>
      <fieldset aria-label={`Perfil Premium${labelSuffix ? ` ${labelSuffix}` : ''}`} style={{ display: 'grid', gap: '6px', margin: 0, padding: '9px', border: '1px solid #7c3aed', borderRadius: '6px', color: '#cbd5e1', fontSize: '10px' }}>
        <legend style={{ color: '#c4b5fd', padding: '0 4px' }}>Perfil Premium · configura cada beneficio</legend>
        {getSaasModulesForRole(role).map(({ key, label }) => (
          <label key={key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
            <span>{label}</span>
            <select
              aria-label={`Estado de ${label}${labelSuffix ? ` ${labelSuffix}` : ''}`}
              value={safeModules[key]}
              onChange={event => onChange({ ...safeModules, [key]: event.target.value }, key)}
              style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', borderRadius: '4px', padding: '3px', fontSize: '10px' }}
            >
              <option value="active">Activo</option>
              <option value="locked">Candado</option>
              <option value="hidden">Oculto</option>
            </select>
          </label>
        ))}
      </fieldset>
    </div>
  );
}

function SaasModuleAccess({ modules, moduleKey, label, children, lockedMessage }) {
  const state = getSaasModuleState(modules, moduleKey);
  if (state === 'hidden') return null;
  if (state === 'locked') {
    return (
      <section role="status" aria-label={`${label} con candado`} style={{ padding: '12px', border: '1px solid #f59e0b', borderRadius: '8px', backgroundColor: '#451a03', color: '#fde68a', fontSize: '11px' }}>
        <strong>{label} está bloqueado por tu plan.</strong> {lockedMessage || 'Sube de plan o contacta al desarrollador para activarlo.'}
      </section>
    );
  }
  return children || null;
}

const hasManualDeveloperAccountVisibility = account => (
  account?.app_settings?.developerAccountVisibilityManuallySet === true
  || account?.app_settings?.developerAccountVisible === true
);

export const shouldShowDeveloperAccount = (account, currentTime = Date.now()) => {
  const appSettings = account?.app_settings || {};
  if (appSettings.developerAccountVisibilityManuallySet === true) {
    return appSettings.developerAccountVisible === true;
  }
  if (appSettings.developerAccountVisible === true) return true;
  if (account?.isIndefinite === true || account?.is_indefinite === true) return false;
  const expiryValue = account?.subscription_expires_at
    || account?.expiresAt
    || account?.expires_at;
  if (!expiryValue) return false;
  const expiry = new Date(expiryValue).getTime();
  const now = currentTime instanceof Date
    ? currentTime.getTime()
    : typeof currentTime === 'number'
      ? currentTime
      : new Date(currentTime).getTime();
  return Number.isFinite(expiry)
    && Number.isFinite(now)
    && expiry > now
    && expiry - now <= 2 * DAY_MS;
};

export const getSaasPlanComponents = (plan, role) => {
  const normalizedName = String(plan?.name || '')
    .toLowerCase()
    .replace(/[áä]/g, 'a')
    .replace(/[éë]/g, 'e')
    .replace(/[íï]/g, 'i')
    .replace(/[óö]/g, 'o')
    .replace(/[úü]/g, 'u');
  const tier = /\bsuperior\b|\bpremium\b/.test(normalizedName)
    ? 'superior'
    : /\bbasico\b|\bbasic\b/.test(normalizedName)
      ? 'basic'
      : null;
  const configuredComponents = plan?.components
    && typeof plan.components === 'object'
    && !Array.isArray(plan.components)
    ? plan.components
    : {};
  const profile = ['premium', 'basic', 'personal'].includes(configuredComponents.profile)
    ? configuredComponents.profile
    : tier === 'superior' ? 'premium' : tier === 'basic' ? 'basic' : null;
  const uiMode = typeof configuredComponents.fullInterface === 'boolean'
    ? (configuredComponents.fullInterface ? 'full' : 'basic')
    : profile === 'basic' ? 'basic' : profile ? 'full' : null;
  const profileDefaults = profile ? getSaasProfileDefaults(profile, role).modules : null;
  const modules = normalizeSaasModules(profileDefaults
    ? { ...profileDefaults, ...configuredComponents.modules }
    : configuredComponents.modules, uiMode !== 'basic');
  const suppliesEnabled = role === 'independent'
    && (typeof configuredComponents.suppliesEnabled === 'boolean'
      ? configuredComponents.suppliesEnabled
      : profile === 'premium' || tier === 'superior');

  return {
    tier,
    profile,
    uiMode,
    modules,
    suppliesEnabled
  };
};

const defaultSaasPlanComponents = (name, role, profile) => {
  if (['premium', 'basic', 'personal'].includes(profile)) {
    return getSaasProfileDefaults(profile, role);
  }
  const defaults = getSaasPlanComponents({ name }, role);
  return {
    modules: normalizeSaasModules(
      String(name || '').trim() ? defaults.modules : {},
      Boolean(String(name || '').trim()) && defaults.uiMode !== 'basic'
    ),
    suppliesEnabled: defaults.suppliesEnabled
  };
};

const resolveSupabaseProfileId = async (profile) => {
  const idCandidates = [
    profile?.authUserId,
    profile?.user_id,
    profile?.userId,
    profile?.profile_id,
    profile?.profileId,
    profile?.id
  ].filter((value, index, values) => isUuid(value) && values.indexOf(value) === index);

  for (const id of idCandidates) {
    const { data, error } = await supabase
      .from('user_profiles')
      .select('id')
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    if (data?.id) return data.id;
  }

  const entityId = profile?.entityId || profile?.entity_id || profile?.id;
  if (entityId) {
    const { data, error } = await supabase
      .from('user_profiles')
      .select('id')
      .eq('entity_id', entityId)
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    if (data?.id) return data.id;
  }

  const username = profile?.profileUsername || profile?.username || profile?.user_name || profile?.usernameAdmin;
  if (username) {
    const { data, error } = await supabase
      .from('user_profiles')
      .select('id')
      .eq('username', username)
      .maybeSingle();
    if (error) throw error;
    if (data?.id) return data.id;
  }

  return null;
};

const ensureSupabaseProfileId = async (profile) => {
  const existingId = await resolveSupabaseProfileId(profile);
  if (existingId) return existingId;

  const entityId = profile?.bookingEntityId || profile?.entityId || profile?.entity_id || profile?.id;
  let entity = null;
  if (entityId) {
    const { data, error } = await supabase
      .from('booking_entities')
      .select('id,tenant_id,entity_type,name,user_id')
      .eq('id', entityId)
      .maybeSingle();
    if (error) throw error;
    entity = data;
  }

  const authUserId = [
    profile?.authUserId,
    profile?.user_id,
    profile?.userId,
    profile?.profile_id,
    profile?.profileId,
    entity?.user_id
  ].find(isUuid);
  if (!authUserId) {
    throw new Error(`No se puede sincronizar el perfil${entityId ? ` de la entidad ${entityId}` : ''}: no se encontró un ID de usuario de Auth.`);
  }

  const roleValue = profile?.role;
  const role = ['developer', 'admin', 'barber', 'independent'].includes(roleValue)
    ? roleValue
    : roleValue === 'superadmin'
      ? 'developer'
      : roleValue === 'barbero_independiente'
        || profile?.kind === 'independent'
        || profile?.esIndependiente === true
        || entity?.entity_type === 'independent'
          ? 'independent'
          : roleValue === 'admin'
            || profile?.kind === 'tenant'
            || profile?.esBarberoAdministrador === true
              ? 'admin'
              : 'barber';
  const tenantId = profile?.tenant_id || profile?.tenantId || profile?.sedeId || entity?.tenant_id || null;
  const resolvedEntityId = role === 'developer'
    ? null
    : role === 'admin' || role === 'independent'
      ? (profile?.entity_id || tenantId)
      : (profile?.entity_id || profile?.entityId || entity?.id || profile?.id);
  const displayName = String(
    profile?.display_name || profile?.nombre || profile?.propietario || profile?.name || entity?.name || profile?.username || ''
  ).trim();
  if (!displayName || (role !== 'developer' && (!tenantId || !resolvedEntityId))) {
    throw new Error('No se puede sincronizar el perfil: faltan el nombre o los datos de sede y entidad requeridos.');
  }

  const profileRow = {
    id: authUserId,
    role,
    display_name: displayName,
    tenant_id: role === 'developer' ? null : tenantId,
    entity_id: resolvedEntityId,
    ...(profile?.username || profile?.profileUsername || profile?.usernameAdmin
      ? { username: profile.username || profile.profileUsername || profile.usernameAdmin }
      : {})
  };
  const { data, error } = await supabase
    .from('user_profiles')
    .upsert(profileRow, { onConflict: 'id' })
    .select('id')
    .maybeSingle();
  if (error) throw error;
  if (!data?.id) throw new Error('Supabase no confirmó la sincronización del perfil.');
  return data.id;
};

const readSelfManagementTimer = (profileId) => {
  const saved = readProfileOverrides()[profileId]?.barber_self_management;
  return {
    enabled: Boolean(saved?.enabled),
    hidden: Boolean(saved?.hidden),
    paused: Boolean(saved?.paused),
    blocked: Boolean(saved?.blocked),
    startedAt: saved?.startedAt || null,
    expiresAt: saved?.expiresAt || null,
    remainingMs: Number(saved?.remainingMs) || SELF_MANAGEMENT_TRIAL_MS
  };
};

const isPaidAppointment = (appointment) => (
  ['completed', 'completada'].includes(appointment?.status || appointment?.estado)
);
const appointmentDate = (appointment) => appointment?.appointment_date || appointment?.fecha || '';
const appointmentRevenue = (appointment) => Number(appointment?.price ?? appointment?.precio) || 0;
const appointmentStatus = (appointment) => appointment?.status || appointment?.estado || '';
const appointmentCustomerName = (appointment) => String(appointment?.customer_name || appointment?.cliente || '').trim();
const isQuickCharge = (appointment) => {
  const chargeType = appointment?.chargeType || appointment?.tipoCobro || appointment?.charge_type || '';
  const customerName = appointmentCustomerName(appointment).toLocaleLowerCase('es');
  const time = String(appointment?.appointment_time || appointment?.hora || '');
  return ['quick', 'walk_in', 'sin_cita'].includes(chargeType)
    || /^cliente presencial(?: \(efectivo\))?$/.test(customerName)
    || /^cliente \(pago por transferencia\)$/.test(customerName)
    || time === 'Atención Inmediata (QR)';
};
const isNoShowAppointment = (appointment) => (
  /no asist|inasisten|no se present/i.test(String(appointment?.cancellation_reason || appointment?.motivoCancelacion || ''))
);
const summarizeRecentClientHistory = (appointments, customerName) => {
  const normalizedName = String(customerName || '').trim().toLocaleLowerCase('es');
  if (!normalizedName || isQuickCharge({ cliente: customerName })) return null;
  const recent = appointments
    .filter(appointment => appointmentCustomerName(appointment).toLocaleLowerCase('es') === normalizedName)
    .sort((left, right) => (
      `${appointmentDate(right)} ${right.appointment_time || right.hora || ''}`
        .localeCompare(`${appointmentDate(left)} ${left.appointment_time || left.hora || ''}`)
    ))
    .slice(0, 5);
  if (!recent.length) return null;
  return {
    completed: recent.filter(appointment => isPaidAppointment(appointment)).length,
    cancelled: recent.filter(appointment => ['cancelled', 'cancelada'].includes(appointmentStatus(appointment))).length
  };
};
const summarizeAppointmentSales = (appointments) => {
  const completed = appointments.filter(isPaidAppointment);
  const cancelled = appointments.filter(appointment => ['cancelled', 'cancelada'].includes(appointmentStatus(appointment)));
  return {
    scheduledIncome: completed.filter(appointment => !isQuickCharge(appointment)).reduce((sum, appointment) => sum + appointmentRevenue(appointment), 0),
    quickIncome: completed.filter(isQuickCharge).reduce((sum, appointment) => sum + appointmentRevenue(appointment), 0),
    totalProduced: completed.reduce((sum, appointment) => sum + appointmentRevenue(appointment), 0),
    cancellations: cancelled.filter(appointment => !isNoShowAppointment(appointment)).length,
    noShows: cancelled.filter(isNoShowAppointment).length
  };
};
const readLocalShopLedger = (tenantId) => {
  try {
    const saved = JSON.parse(localStorage.getItem('gol_cut_shop_cash_ledger_v1') || '{}');
    const entries = saved && typeof saved === 'object' && !Array.isArray(saved)
      ? saved[tenantId]
      : null;
    return { entries: Array.isArray(entries) ? entries : [], error: '' };
  } catch (error) {
    return { entries: [], error: `No se pudo leer la caja local del establecimiento: ${error.message}` };
  }
};
const sumPaidAppointments = (appointments, matchesDate) => appointments
  .filter(appointment => isPaidAppointment(appointment) && matchesDate(appointmentDate(appointment)))
  .reduce((total, appointment) => total + appointmentRevenue(appointment), 0);
const formatRemainingTime = (milliseconds) => {
  const totalMinutes = Math.max(0, Math.ceil(milliseconds / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours} h ${minutes} min`;
};

const requestStaffApi = async (path, options = {}) => {
  if (!supabase || !supabaseConfigured) throw new Error('La autenticación compartida no está configurada.');
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session) throw new Error('La sesión expiró. Inicia sesión nuevamente.');

  const response = await fetch(path, {
    ...options,
    headers: {
      Authorization: `Bearer ${data.session.access_token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'No se pudo completar la operación.');
  return result;
};

const registrarAuditoriaFrontend = async ({ tenantId, actor, actionType, details }) => {
  if (!supabaseConfigured) return;
  const { error } = await supabase.from('audit_logs').insert({
    tenant_id: tenantId || null,
    actor_name: actor?.nombre || actor?.username || 'Desarrollador',
    actor_role: actor?.perfilRole || actor?.role || 'developer',
    action_type: actionType,
    details_before_after: details
  });
  if (error) throw error;
};

const MENSAJE_PAUSA_SEDE = 'Lo sentimos mucho, la sede se encuentra cerrada por día libre o evento especial el día de hoy.';
const TURNOS_DISPONIBLES = { Mañana: false, Tarde: false, Noche: false };
const HORAS_DISPONIBLES = ['08:00 AM', '08:30 AM', '09:00 AM', '09:30 AM', '10:00 AM', '10:30 AM', '11:00 AM', '11:30 AM', '12:00 PM', '12:30 PM', '02:00 PM', '02:30 PM', '03:00 PM', '03:30 PM', '04:00 PM', '04:30 PM', '05:00 PM', '05:30 PM', '06:00 PM', '06:30 PM', '07:00 PM', '07:30 PM'];
const DEFAULT_PRODUCTS = [
  { id: 'p1', nombre: 'Cera Moldear Mate Gold', precio: 30000, stock: 3 },
  { id: 'p2', nombre: 'Champú Anticaída Barba & Cabello', precio: 45000, stock: 10 }
];
const DEFAULT_SERVICES = [
  { id: 's1', nombre: 'Corte de Cabello Clásico', precio: 25000, duracion: '30 min' },
  { id: 's2', nombre: 'Barba Tradicional con Toalla Caliente', precio: 15000, duracion: '20 min' },
  { id: 's3', nombre: 'Combo Corte + Barba', precio: 35000, duracion: '45 min' }
];
const DEFAULT_INCENTIVES = [
  {
    id: 'inc1',
    tipo: 'cumpleanos',
    titulo: 'Descuento Cumpleaños Cliente',
    descripcion: 'Los clientes obtienen un 10% de descuento automático al reservar en su día.',
    activo: true,
    porcentaje: 10,
    destinatario: 'Todos los Clientes'
  },
  {
    id: 'inc2',
    tipo: 'barbero',
    titulo: 'Premio Alquiler Silla Barbero',
    descripcion: 'Barberos que superen la meta mensual ganan descuento en alquiler.',
    activo: true,
    metaCitas: 15,
    porcentaje: 5,
    destinatario: 'Todos los Barberos'
  }
];

const fechaVencimiento = (cuenta) => {
  if (!cuenta || cuenta.isIndefinite || cuenta.is_indefinite) return null;
  const expiresAt = cuenta.expiresAt || cuenta.expires_at;
  if (expiresAt) {
    const timestamp = new Date(expiresAt).getTime();
    return Number.isFinite(timestamp) ? timestamp : null;
  }
  if (cuenta.billingCycleStartedAt || cuenta.billing_cycle_started_at) {
    const startedAt = new Date(cuenta.billingCycleStartedAt || cuenta.billing_cycle_started_at).getTime();
    const days = Number(cuenta.billingCycleDays || cuenta.billing_cycle_days || 30);
    if (Number.isFinite(startedAt) && Number.isFinite(days)) return startedAt + days * DAY_MS;
  }
  return null;
};
const diasSuscripcionRestantes = (cuenta, now = Date.now()) => {
  if (cuenta?.isIndefinite || cuenta?.is_indefinite) return null;
  const expiresAt = fechaVencimiento(cuenta);
  return expiresAt === null
    ? Math.max(0, Number(cuenta?.diasRestantes) || 0)
    : Math.max(0, Math.ceil((expiresAt - now) / DAY_MS));
};
const normalizarVencimientoTenant = (tenant) => {
  if (!tenant || tenant.isIndefinite || tenant.is_indefinite || tenant.expiresAt || tenant.expires_at) {
    return tenant;
  }
  const remainingDays = Math.max(0, Number(tenant.diasRestantes) || 0);
  return {
    ...tenant,
    isIndefinite: false,
    expiresAt: new Date(Date.now() + remainingDays * DAY_MS).toISOString()
  };
};
const etiquetaSuscripcion = (cuenta, now = Date.now()) => (
  cuenta?.isIndefinite || cuenta?.is_indefinite
    ? 'Cuenta activa'
    : `${diasSuscripcionRestantes(cuenta, now)} días`
);
const cicloDePagoVencido = (cuenta, now = Date.now()) => (
  !cuenta?.isIndefinite
  && !cuenta?.is_indefinite
  && fechaVencimiento(cuenta) !== null
  && fechaVencimiento(cuenta) <= now
);
const cuentaBloqueada = (cuenta, now = Date.now()) => (
  !cuenta ||
  cuenta.estadoLicencia !== 'Activa' ||
  Boolean(cuenta.bloqueadoDesarrollador)
  || Boolean(cuenta.accessDisabled)
  || cicloDePagoVencido(cuenta, now)
  || Boolean(cuenta.autoSubscriptionLocked)
);
export const publicCatalogTenantIsActive = (tenant) => (
  (typeof tenant?.license_status !== 'string' || tenant.license_status === 'active')
  && !tenant?.developer_blocked
);
const barberoAccesoAnulado = (barbero) => Boolean(
  barbero?.pausado
  || barbero?.active === false
  || (barbero?.accessBlocked ?? barbero?.isLocked)
  || barbero?.accessDisabled
);
const barberoBloqueado = (barbero, now = Date.now()) => (
  barberoAccesoAnulado(barbero) || cicloDePagoVencido(barbero, now)
);
const barberoAccesoBloqueado = (barbero, now = Date.now()) => (
  barberoBloqueado(barbero, now) || Boolean(barbero?.autoSubscriptionLocked)
);
const inactivoPorDias = (account, now = Date.now(), days = 30) => {
  const lastActiveAt = account?.lastActiveAt || account?.last_active_at || account?.createdAt;
  const timestamp = lastActiveAt ? new Date(lastActiveAt).getTime() : NaN;
  return Number.isFinite(timestamp) && now - timestamp >= days * DAY_MS;
};
const fechaLocalIso = (date = new Date()) => (
  new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
);
const fueraDelHorarioHabitual = (date = new Date()) => {
  const minutes = date.getHours() * 60 + date.getMinutes();
  return minutes < 8 * 60 || minutes >= 20 * 60;
};
const leerLogo = (file) => new Promise((resolve, reject) => {
  if (!file || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    reject(new Error('Selecciona una imagen PNG, JPG o WebP.'));
    return;
  }
  if (file.size > 120 * 1024) {
    reject(new Error('La imagen debe pesar máximo 120 KB.'));
    return;
  }

  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(new Error('No se pudo leer la imagen.'));
  reader.readAsDataURL(file);
});

export default function App() {
  const [activeRole, setActiveRole] = useState('cliente');
  const [isLoginOpen, setIsLoginOpen] = useState(false);
  const [usuarioAutenticado, setUsuarioAutenticado] = useState(null);
  const [platformDeveloperConfig, setPlatformDeveloperConfig] = useState(null);
  const [developerConfigError, setDeveloperConfigError] = useState('');
  const [appActivityError, setAppActivityError] = useState('');
  const [currentTime, setCurrentTime] = useState(Date.now());
  const [tenantVistaDesarrolladorId, setTenantVistaDesarrolladorId] = useState(null);
  const [perfilVistaDesarrolladorId, setPerfilVistaDesarrolladorId] = useState(null);
  const [barberoVistaDesarrolladorId, setBarberoVistaDesarrolladorId] = useState(null);
  const [developerInspectionSession, setDeveloperInspectionSession] = useState(null);
  const isDeveloperInspecting = Boolean(developerInspectionSession);
  const platformSettingsRevision = useRef(0);
  const outOfHoursActivityAt = useRef(0);

  useEffect(() => {
    const barber = usuarioAutenticado?.barberoObj;
    if (!supabaseConfigured || activeRole !== 'barbero' || usuarioAutenticado?.role !== 'barbero'
      || !barber?.id || !barber?.sedeId || barber.outOfHoursPaused
    ) return undefined;

    const recordActivity = () => {
      const occurredAt = new Date();
      if (!fueraDelHorarioHabitual(occurredAt) || Date.now() - outOfHoursActivityAt.current < 15 * 60 * 1000) return;
      outOfHoursActivityAt.current = Date.now();
      registrarAuditoriaFrontend({
        tenantId: barber.sedeId,
        actor: { nombre: barber.nombre, role: 'barber' },
        actionType: 'barber_out_of_hours_activity',
        details: {
          target_id: barber.id,
          target_name: barber.nombre,
          tenant_id: barber.sedeId,
          activity_at: occurredAt.toISOString(),
          usual_hours_local: { opens_at: '08:00', closes_at: '20:00' }
        }
      }).then(() => setAppActivityError(''))
        .catch(error => setAppActivityError(`No se pudo registrar la actividad fuera de horario: ${error.message}`));
    };

    document.addEventListener('pointerdown', recordActivity);
    document.addEventListener('keydown', recordActivity);
    return () => {
      document.removeEventListener('pointerdown', recordActivity);
      document.removeEventListener('keydown', recordActivity);
    };
  }, [activeRole, usuarioAutenticado]);

  const [usernameInput, setUsernameInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [loginError, setLoginError] = useState('');

  const [slotDuration, setSlotDuration] = useState(() => {
    const saved = localAuthAllowed ? localStorage.getItem('gol_cut_slot_duration') : null;
    return saved ? Number(saved) : 30;
  });
  const [chairFeeConfig, setChairFeeConfig] = useState(() => {
    const guardado = localAuthAllowed ? localStorage.getItem('chairFeeConfig') : null;
    return guardado ? JSON.parse(guardado) : { tipo: 'fijo', valor: 50000 };
  });

  const [credencialesAdmin, setCredencialesAdmin] = useState({
    username: 'admin',
    password: 'admin123',
    nombre: 'Administrador Local'
  });

  const [superAdminCreds, setSuperAdminCreds] = useState(() => {
    const guardado = localAuthAllowed ? localStorage.getItem('gol_cut_superadmin_creds') : null;
    return guardado ? JSON.parse(guardado) : { username: 'elkin-dev26', password: 'elkin2026', nombre: 'SuperAdmin / Desarrollador' };
  });

  useEffect(() => {
    if (!localAuthAllowed) return;
    localStorage.setItem('gol_cut_superadmin_creds', JSON.stringify(superAdminCreds));
  }, [superAdminCreds]);

  const [devConfig, setDevConfig] = useState(() => {
    const guardado = localStorage.getItem('gol_cut_dev_config');
    return guardado ? JSON.parse(guardado) : {
      nombrePlataforma: 'GOL CUT BARBER',
      whatsappSoporte: '573001234567',
      mensajeRenovacion: 'Hola Elkin, deseo renovar mi membresía mensual de Gol Cut Barber.',
    };
  });
  const [platformSettingsError, setPlatformSettingsError] = useState('');

  useEffect(() => {
    if (supabaseConfigured) return;
    localStorage.setItem('gol_cut_dev_config', JSON.stringify(devConfig));
  }, [devConfig]);

  useEffect(() => {
    document.title = devConfig.nombrePlataforma || 'GOL CUT BARBER';
  }, [devConfig.nombrePlataforma]);

  useEffect(() => {
    if (!supabaseConfigured) return;
    const revisionAtRequest = platformSettingsRevision.current;
    fetch('/api/public/settings')
      .then(async response => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'No se pudo cargar la configuración de plataforma.');
        return result.settings;
      })
      .then(settings => {
        if (revisionAtRequest !== platformSettingsRevision.current) return;
        setDevConfig(current => ({
          ...current,
          nombrePlataforma: settings.platform_name,
          whatsappSoporte: settings.support_whatsapp,
          mensajeRenovacion: settings.renewal_message
        }));
      })
      .catch(error => {
        if (revisionAtRequest === platformSettingsRevision.current) {
          setPlatformSettingsError(error.message);
        }
      });
  }, []);

  const guardarConfiguracionPlataforma = useCallback((settings) => {
    platformSettingsRevision.current += 1;
    setDevConfig(current => ({
      ...current,
      nombrePlataforma: settings.platform_name,
      whatsappSoporte: settings.support_whatsapp,
      mensajeRenovacion: settings.renewal_message
    }));
  }, []);

  const [incentivos, setIncentivos] = useState(() => {
    const guardado = localAuthAllowed ? localStorage.getItem('gol_cut_incentivos') : null;
    if (guardado) return JSON.parse(guardado);
    return DEFAULT_INCENTIVES;
  });

  useEffect(() => {
    if (!localAuthAllowed) return;
    localStorage.setItem('gol_cut_incentivos', JSON.stringify(incentivos));
  }, [incentivos]);

  useEffect(() => {
    if (!localAuthAllowed) return;
    localStorage.setItem('chairFeeConfig', JSON.stringify(chairFeeConfig));
  }, [chairFeeConfig]);

  useEffect(() => {
    if (!localAuthAllowed) return;
    localStorage.setItem('gol_cut_slot_duration', String(slotDuration));
  }, [slotDuration]);

  const [tenants, setTenants] = useState(() => {
    const guardado = localAuthAllowed ? localStorage.getItem('gol_cut_tenants') : null;
    if (guardado) return JSON.parse(guardado).map(normalizarVencimientoTenant);
    return [
      { 
        id: 't1', 
        quick_turn_enabled: false,
        codigoPublico: 't1',
        nombreBarberia: 'Gol Cut Barber - Sede Principal', 
        nombreAnterior: 'Gol Cut Barber Inicial', 
        dueno: 'Elkin Ramírez', 
        estadoLicencia: 'Activa', 
        bloqueadoDesarrollador: false,
        agendaPausada: false,
        mensajePausaGeneral: MENSAJE_PAUSA_SEDE,
        globalTimer: { ...TURNOS_DISPONIBLES },
        diasRestantes: 28, 
        expiresAt: new Date(Date.now() + 28 * DAY_MS).toISOString(),
        isIndefinite: false,
        whatsappContacto: '573001234567',
        usernameAdmin: 'admin',
        passwordAdmin: 'admin123'
      },
      { 
        id: 't2', 
        quick_turn_enabled: false,
        codigoPublico: 't2',
        nombreBarberia: 'Barbería Mijares', 
        nombreAnterior: 'Barbería SENA', 
        dueno: 'Mijares Admin', 
        estadoLicencia: 'Activa', 
        bloqueadoDesarrollador: false,
        agendaPausada: false,
        mensajePausaGeneral: MENSAJE_PAUSA_SEDE,
        globalTimer: { ...TURNOS_DISPONIBLES },
        diasRestantes: 30, 
        expiresAt: new Date(Date.now() + 30 * DAY_MS).toISOString(),
        isIndefinite: false,
        whatsappContacto: '573009876543',
        usernameAdmin: 'mijares',
        passwordAdmin: 'mijares2026'
      }
    ];
  });

  useEffect(() => {
    if (!localAuthAllowed) return;
    localStorage.setItem('gol_cut_tenants', JSON.stringify(tenants));
  }, [tenants]);

  const [barberos, setBarberos] = useState(() => {
    const guardado = localAuthAllowed ? localStorage.getItem('gol_cut_barberos') : null;
    if (guardado) return JSON.parse(guardado);
    return [
      { id: 'b1', username: 'elkin', nombre: 'Elkin Ramírez', especialidad: 'Estilista Profesional', estado: 'Activo', claveAcceso: 'barbero123', pausado: false, mensajePausa: 'Elkin no laborará este día por motivos personales.', billingCycleDays: 30, billingCycleStartedAt: new Date().toISOString(), isLocked: false, sedeId: 't1' },
      { id: 'b2', username: 'mateo', nombre: 'Mateo Gómez', especialidad: 'Barbero Senior', estado: 'Activo', claveAcceso: 'mateo2026', pausado: false, mensajePausa: 'Mateo se encuentra en evento especial hoy.', billingCycleDays: 30, billingCycleStartedAt: new Date().toISOString(), isLocked: false, sedeId: 't1' },
      { id: 'b3', username: 'carlos', nombre: 'Carlos Mijares', especialidad: 'Master Barber', estado: 'Activo', claveAcceso: 'carlos2026', pausado: false, mensajePausa: 'Carlos descansa hoy.', billingCycleDays: 30, billingCycleStartedAt: new Date().toISOString(), isLocked: false, sedeId: 't2' }
    ];
  });

  useEffect(() => {
    if (!localAuthAllowed) return;
    localStorage.setItem('gol_cut_barberos', JSON.stringify(barberos));
  }, [barberos]);

  const [perfilesIndependientes, setPerfilesIndependientes] = useState(() => {
    const guardado = localAuthAllowed ? localStorage.getItem('gol_cut_perfiles_independientes') : null;
    if (guardado) return JSON.parse(guardado);
    const antiguo = localAuthAllowed ? localStorage.getItem('perfilIndependiente') : null;
    if (antiguo) return [JSON.parse(antiguo)];
    return [
      {
        id: 'indep_tenant',
        quick_turn_enabled: false,
        nombreBarberia: 'Barbería Independiente (Solista)',
        nombreAnterior: 'Barbería Solista Inicial',
        username: 'independiente',
        clave: 'solo2026',
        propietario: 'Juan Solista',
        estadoLicencia: 'Activa',
        bloqueadoDesarrollador: false,
        billingCycleDays: 30,
        billingCycleStartedAt: new Date().toISOString(),
        accessBlocked: false,
        codigoPublico: 'indep_tenant',
        diasRestantes: 30,
        agendaPausada: false,
        mensajePausa: 'Lo siento, hoy no tendré servicio de barbería independiente.',
        ingresosMesAnterior: 1450000,
        serviciosPropios: [
          { id: 'si1', nombre: 'Corte Ejecutivo Solo', precio: 30000, duracion: '30 min' },
          { id: 'si2', nombre: 'Arreglo de Barba Pro', precio: 20000, duracion: '20 min' }
        ]
      }
    ];
  });

  useEffect(() => {
    if (!localAuthAllowed) return;
    localStorage.setItem('gol_cut_perfiles_independientes', JSON.stringify(perfilesIndependientes));
  }, [perfilesIndependientes]);

  const [productos, setProductos] = useState(() => {
    const saved = localAuthAllowed ? localStorage.getItem('gol_cut_products') : null;
    return saved ? JSON.parse(saved) : DEFAULT_PRODUCTS;
  });

  const [servicios, setServicios] = useState(() => {
    const saved = localAuthAllowed ? localStorage.getItem('gol_cut_services') : null;
    return saved ? JSON.parse(saved) : DEFAULT_SERVICES;
  });

  useEffect(() => {
    if (!localAuthAllowed) return;
    localStorage.setItem('gol_cut_products', JSON.stringify(productos));
  }, [productos]);

  useEffect(() => {
    if (!localAuthAllowed) return;
    localStorage.setItem('gol_cut_services', JSON.stringify(servicios));
  }, [servicios]);

  const [citas, setCitas] = useState(() => {
    const saved = localAuthAllowed ? localStorage.getItem('gol_cut_citas_mes') : null;
    const lastReset = localAuthAllowed ? localStorage.getItem('gol_cut_last_reset') : null;
    if (!localAuthAllowed) return [];
    const now = Date.now();
    const unMesMs = 30 * 24 * 60 * 60 * 1000;

    if (!lastReset || now - Number(lastReset) > unMesMs) {
      localStorage.setItem('gol_cut_last_reset', String(now));
      return [
        { id: 'c1', cliente: 'Juan Pérez', barbero: 'Elkin Ramírez', servicio: 'Corte de Cabello Clásico', fecha: '2026-11-08', hora: '10:00 AM', precio: 22500, estado: 'completada', metodoPago: 'efectivo', registradoEnApp: true, motivoCancelacion: null },
        { id: 'c2', cliente: 'Carlos Gómez', barbero: 'Elkin Ramírez', servicio: 'Combo Corte + Barba', fecha: '2026-11-08', hora: '11:30 AM', precio: 35000, estado: 'completada', metodoPago: 'transferencia', registradoEnApp: true, motivoCancelacion: null }
      ];
    }
    return saved ? JSON.parse(saved) : [];
  });

  useEffect(() => {
    if (!localAuthAllowed) return;
    localStorage.setItem('gol_cut_citas_mes', JSON.stringify(citas));
  }, [citas]);

  useEffect(() => {
    if (!platformDeveloperConfig) return;
    setTenants(current => current.map(account => {
      const autoSubscriptionLocked = evaluateAutoSubscriptionLock(account, platformDeveloperConfig, currentTime);
      return account.autoSubscriptionLocked === autoSubscriptionLocked
        ? account
        : { ...account, autoSubscriptionLocked };
    }));
    setBarberos(current => current.map(account => {
      const autoSubscriptionLocked = evaluateAutoSubscriptionLock(account, platformDeveloperConfig, currentTime);
      return account.autoSubscriptionLocked === autoSubscriptionLocked
        ? account
        : { ...account, autoSubscriptionLocked };
    }));
    setPerfilesIndependientes(current => current.map(account => {
      const autoSubscriptionLocked = evaluateAutoSubscriptionLock(account, platformDeveloperConfig, currentTime);
      return account.autoSubscriptionLocked === autoSubscriptionLocked
        ? account
        : { ...account, autoSubscriptionLocked };
    }));
  }, [currentTime, platformDeveloperConfig]);

  useEffect(() => {
    const timer = window.setInterval(() => setCurrentTime(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const tenantPrincipal = tenants.find(tenant => tenant.entityType !== 'independent') || tenants[0];
  const tenantActualParaAdmin = tenants.find(t => t.id === usuarioAutenticado?.tenantObj?.id)
    || tenants.find(t => t.id === tenantVistaDesarrolladorId)
    || tenantPrincipal;
  const [tenantLogo, setTenantLogo] = useState(tenantActualParaAdmin?.logo || '');
  useEffect(() => {
    if (!supabaseConfigured && activeRole === 'admin') {
      setTenantLogo(tenantActualParaAdmin?.logo || '');
    }
  }, [activeRole, tenantActualParaAdmin?.id, tenantActualParaAdmin?.logo]);
  const [loadedSettingsTenantId, setLoadedSettingsTenantId] = useState(null);
  const [loadedIndependentSettingsId, setLoadedIndependentSettingsId] = useState(null);
  const [tenantSettingsError, setTenantSettingsError] = useState('');
  const settingsSaveQueue = useRef(Promise.resolve());

  const independentId = activeRole === 'barbero_independiente'
    ? usuarioAutenticado?.perfilIndepObj?.id || perfilVistaDesarrolladorId
    : null;
  const barberId = activeRole === 'barbero'
    ? usuarioAutenticado?.barberoObj?.id || barberoVistaDesarrolladorId
    : null;
  const independentProfile = independentId
    ? perfilesIndependientes.find(profile => profile.id === independentId)
      || usuarioAutenticado?.perfilIndepObj
    : null;
  const barberProfile = barberId
    ? barberos.find(profile => profile.id === barberId)
      || usuarioAutenticado?.barberoObj
    : null;
  const settingsTenantId = activeRole === 'admin'
    ? tenantActualParaAdmin?.id
    : independentProfile
      ? independentProfile.sedeId || independentId
      : barberProfile
        ? barberProfile.sedeId || usuarioAutenticado?.tenantObj?.id
        : null;
  const settingsProfileId = activeRole === 'admin'
    ? tenantActualParaAdmin?.authUserId
    : independentProfile?.authUserId
      || barberProfile?.authUserId
      || (independentProfile ? usuarioAutenticado?.perfilIndepObj?.authUserId : null)
      || (barberProfile ? usuarioAutenticado?.barberoObj?.authUserId : null);

  useEffect(() => {
    if (!supabaseConfigured || !settingsTenantId) {
      setLoadedSettingsTenantId(null);
      setLoadedIndependentSettingsId(null);
      return undefined;
    }

    let active = true;
    setLoadedSettingsTenantId(null);
    setLoadedIndependentSettingsId(null);
    requestStaffApi(`/api/tenants/settings?id=${encodeURIComponent(settingsTenantId)}`)
      .then(result => {
        if (!active) return;
        const settings = result.settings || {};
        if (independentId) {
          const ownServices = settings.independentServices?.[independentId];
          setPerfilesIndependientes(current => current.map(profile => profile.id === independentId ? {
            ...profile,
            serviciosPropios: Array.isArray(ownServices) ? ownServices : [],
            logo: settings.independentLogos?.[independentId] || '',
            independentSupplies: Array.isArray(settings.independentSupplies?.[independentId])
              ? settings.independentSupplies[independentId]
              : [],
            independentSuppliesEnabled: typeof settings.saasMembership?.independentSuppliesEnabled === 'boolean'
              ? settings.saasMembership.independentSuppliesEnabled
              : profile.independentSuppliesEnabled,
            profilePhoto: settings.profilePhotos?.[settingsProfileId] || ''
          } : profile));
          setLoadedIndependentSettingsId(independentId);
          setTenantSettingsError('');
          return;
        }
        if (barberId) {
          setBarberos(current => current.map(profile => profile.id === barberId
            ? { ...profile, profilePhoto: settings.profilePhotos?.[settingsProfileId] || '' }
            : profile));
          setTenantSettingsError('');
          setLoadedSettingsTenantId(settingsTenantId);
          return;
        }
        setProductos(Array.isArray(settings.products) ? settings.products : DEFAULT_PRODUCTS);
        setServicios(Array.isArray(settings.services) ? settings.services : DEFAULT_SERVICES);
        setIncentivos(Array.isArray(settings.incentives) ? settings.incentives : DEFAULT_INCENTIVES);
        if (settings.chairFeeConfig && typeof settings.chairFeeConfig === 'object') {
          setChairFeeConfig(settings.chairFeeConfig);
        } else {
          setChairFeeConfig({ tipo: 'fijo', valor: 50000 });
        }
        setSlotDuration([30, 60].includes(Number(settings.slotDuration)) ? Number(settings.slotDuration) : 30);
        setTenantLogo(settings.logo || '');
        setTenants(current => current.map(tenant => tenant.id === settingsTenantId
          ? { ...tenant, profilePhoto: settings.profilePhotos?.[settingsProfileId] || '' }
          : tenant));
        setTenantSettingsError('');
        setLoadedSettingsTenantId(settingsTenantId);
      })
      .catch(error => {
        if (!active) return;
        setTenantSettingsError(error.message || 'No se pudo cargar la configuración de la sede.');
      });
    return () => {
      active = false;
    };
  }, [
    activeRole,
    tenantActualParaAdmin?.id,
    tenantActualParaAdmin?.authUserId,
    usuarioAutenticado?.perfilIndepObj?.id,
    usuarioAutenticado?.perfilIndepObj?.sedeId,
    independentProfile?.authUserId,
    independentProfile?.sedeId,
    usuarioAutenticado?.barberoObj?.id,
    usuarioAutenticado?.barberoObj?.sedeId,
    barberProfile?.authUserId,
    barberProfile?.sedeId,
    perfilVistaDesarrolladorId,
    barberoVistaDesarrolladorId,
    independentId,
    barberId,
    settingsTenantId,
    settingsProfileId
  ]);

  useEffect(() => {
    const tenantId = tenantActualParaAdmin?.id;
    if (!supabaseConfigured || activeRole !== 'admin' || !tenantId || loadedSettingsTenantId !== tenantId) return undefined;

    const settings = {
      products: productos,
      services: servicios,
      incentives: incentivos,
      chairFeeConfig,
      slotDuration
    };
    const timer = window.setTimeout(() => {
      settingsSaveQueue.current = settingsSaveQueue.current
        .catch(() => {})
        .then(() => requestStaffApi('/api/tenants/settings', {
          method: 'PATCH',
          body: JSON.stringify({ id: tenantId, settings })
        }))
        .then(() => setTenantSettingsError(''))
        .catch(error => setTenantSettingsError(error.message || 'No se pudieron guardar los cambios de la sede.'));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [activeRole, tenantActualParaAdmin?.id, loadedSettingsTenantId, productos, servicios, incentivos, chairFeeConfig, slotDuration]);

  const perfilIndependienteActual = perfilesIndependientes.find(pi => pi.id === usuarioAutenticado?.perfilIndepObj?.id)
    || perfilesIndependientes.find(pi => pi.id === perfilVistaDesarrolladorId)
    || perfilesIndependientes[0];
  const isDeveloperView = usuarioAutenticado?.role === 'superadmin';
  const barberoSesionActual = usuarioAutenticado?.barberoObj
    ? barberos.find(barber => barber.id === usuarioAutenticado.barberoObj.id) || usuarioAutenticado.barberoObj
    : null;
  const barberoVistaDesarrollador = isDeveloperView
    ? barberos.find(barber => barber.id === barberoVistaDesarrolladorId)
    : null;
  const barberoParaVista = barberoVistaDesarrollador || barberoSesionActual || barberos[0];
  const sedeBarberoParaVista = tenants.find(tenant => tenant.id === barberoParaVista?.sedeId) || tenantPrincipal;
  const barberNoticeAudience = activeRole === 'barbero'
    && (isDeveloperView || usuarioAutenticado?.role === 'barbero')
    ? barberoParaVista
    : null;
  const platformNoticeTenantId = barberNoticeAudience
    ? barberNoticeAudience.sedeId
    : isDeveloperView && activeRole === 'admin'
      ? tenantActualParaAdmin?.id
      : usuarioAutenticado?.tenantObj?.id
        || usuarioAutenticado?.barberoObj?.sedeId
        || usuarioAutenticado?.perfilIndepObj?.sedeId
        || usuarioAutenticado?.perfilIndepObj?.id;
  const platformNoticeUserId = barberNoticeAudience
    ? barberNoticeAudience.authUserId || barberNoticeAudience.user_id || barberNoticeAudience.id
    : isDeveloperView && activeRole === 'admin'
      ? tenantActualParaAdmin?.authUserId
      : usuarioAutenticado?.id
        || usuarioAutenticado?.tenantObj?.authUserId
        || usuarioAutenticado?.barberoObj?.authUserId
        || usuarioAutenticado?.perfilIndepObj?.authUserId;
  const perfilIndependienteSesionActual = usuarioAutenticado?.perfilIndepObj
    ? perfilesIndependientes.find(profile => profile.id === usuarioAutenticado.perfilIndepObj.id) || usuarioAutenticado.perfilIndepObj
    : null;
  const sedeBarberoAutenticado = tenants.find(t => t.id === barberoSesionActual?.sedeId) || tenantPrincipal;
  const cuentaSesion = usuarioAutenticado?.tenantObj
    ? tenants.find(t => t.id === usuarioAutenticado.tenantObj.id)
    : usuarioAutenticado?.perfilIndepObj
      ? perfilIndependienteSesionActual
      : barberoSesionActual
        ? tenants.find(t => t.id === barberoSesionActual.sedeId)
        : null;
  const cuentaSesionParaAcceso = barberoSesionActual && cuentaSesion
    ? { ...cuentaSesion, accessDisabled: false }
    : cuentaSesion;
  const renewalTarget = perfilIndependienteSesionActual
    ? { targetId: perfilIndependienteSesionActual.id, targetKind: 'booking_entity' }
    : barberoSesionActual
      ? cuentaBloqueada({ ...sedeBarberoAutenticado, accessDisabled: false }, currentTime)
        ? { targetId: sedeBarberoAutenticado?.id, targetKind: 'tenant' }
        : { targetId: barberoSesionActual.id, targetKind: 'booking_entity' }
      : usuarioAutenticado?.tenantObj
        ? { targetId: usuarioAutenticado.tenantObj.id, targetKind: 'tenant' }
        : null;
  const renewalAccount = renewalTarget?.targetKind === 'tenant'
    ? tenants.find(tenant => tenant.id === renewalTarget.targetId)
    : [...perfilesIndependientes, ...barberos].find(account => account.id === renewalTarget?.targetId);
  const renewalSubscriptionExpiresAt = renewalAccount?.subscription_expires_at || null;
  const cuentaSesionBloqueadaManualmente = Boolean(
    usuarioAutenticado?.manualAccessBlocked
    || usuarioAutenticado?.cuentaSuspendidaManualmente
    || barberoSesionActual?.accessBlocked
    || barberoSesionActual?.accessDisabled
    || perfilIndependienteSesionActual?.accessBlocked
    || perfilIndependienteSesionActual?.accessDisabled
    || (usuarioAutenticado?.tenantObj && cuentaSesion?.accessDisabled)
    || cuentaSesion?.bloqueadoDesarrollador
  );
  const cuentaSesionBloqueada = Boolean(usuarioAutenticado && usuarioAutenticado.role !== 'superadmin' && (
    usuarioAutenticado.cuentaSuspendida
    || (barberoSesionActual && barberoAccesoBloqueado(barberoSesionActual, currentTime))
    || (perfilIndependienteSesionActual && barberoAccesoBloqueado(perfilIndependienteSesionActual, currentTime))
    || (cuentaSesionParaAcceso && cuentaBloqueada(cuentaSesionParaAcceso, currentTime))
  ));
  const suscripcionSesionVencida = Boolean(
    (barberoSesionActual && cicloDePagoVencido(barberoSesionActual))
    || (perfilIndependienteSesionActual && cicloDePagoVencido(perfilIndependienteSesionActual))
    || (cuentaSesion && cicloDePagoVencido(cuentaSesion))
  );
  const independentWarningUntil = barberoSesionActual?.independentWarningUntil || null;
  const independentWarningExpired = usuarioAutenticado?.role === 'barber'
    && Boolean(independentWarningUntil)
    && new Date(independentWarningUntil).getTime() <= currentTime;
  const independentSettingsId = activeRole === 'barbero_independiente'
    ? perfilIndependienteActual?.id
    : null;
  const independentSettingsTenantId = independentSettingsId
    ? usuarioAutenticado?.perfilIndepObj?.sedeId || independentSettingsId
    : null;
  const independentServices = useMemo(() => (
    independentSettingsId
      ? perfilesIndependientes.find(profile => profile.id === independentSettingsId)?.serviciosPropios || []
      : []
  ), [independentSettingsId, perfilesIndependientes]);
  useEffect(() => {
    if (!supabaseConfigured
      || !independentSettingsId
      || !independentSettingsTenantId
      || loadedIndependentSettingsId !== independentSettingsId
    ) return undefined;

    const settings = { independentServices: { [independentSettingsId]: independentServices } };
    const timer = window.setTimeout(() => {
      settingsSaveQueue.current = settingsSaveQueue.current
        .catch(() => {})
        .then(() => requestStaffApi('/api/tenants/settings', {
          method: 'PATCH',
          body: JSON.stringify({ id: independentSettingsTenantId, settings })
        }))
        .then(() => setTenantSettingsError(''))
        .catch(error => setTenantSettingsError(error.message || 'No se pudieron guardar los ajustes del perfil independiente.'));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [independentSettingsId, independentSettingsTenantId, independentServices, loadedIndependentSettingsId]);

  const saveIndependentLogo = useCallback(async (profile, logo) => {
    const tenantId = profile?.sedeId || profile?.id;
    if (!tenantId || !profile?.id) throw new Error('No se pudo identificar el perfil independiente.');
    if (supabaseConfigured) {
      await requestStaffApi('/api/tenants/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          id: tenantId,
          settings: { independentLogos: { [profile.id]: logo } }
        })
      });
    } else {
      saveProfileOverride(profile.authUserId || profile.id, { independent_logo: logo });
    }
    setPerfilesIndependientes(current => current.map(item => (
      item.id === profile.id ? { ...item, logo } : item
    )));
  }, []);

  const saveDeveloperAccountVisibility = useCallback(async (profile, visible) => {
    const tenantId = profile?.sedeId || profile?.tenantId || profile?.id;
    if (!tenantId) throw new Error('No se pudo identificar la cuenta para guardar la visibilidad de los datos de pago.');
    const currentTenant = tenants.find(item => item.id === tenantId);
    const previousSettings = currentTenant?.app_settings || profile?.app_settings || {};
    const visibilitySettings = {
      developerAccountVisible: visible === true,
      developerAccountVisibilityManuallySet: true
    };
    let appSettings = {
      ...previousSettings,
      ...visibilitySettings
    };
    const updateVisibility = settings => {
      setTenants(current => current.map(item => item.id === tenantId
        ? { ...item, app_settings: settings }
        : item));
      setPerfilesIndependientes(current => current.map(item => item.id === profile.id
        ? { ...item, app_settings: settings }
        : item));
    };
    updateVisibility(appSettings);
    try {
      if (supabaseConfigured) {
        const result = await requestStaffApi('/api/tenants/settings', {
          method: 'PATCH',
          body: JSON.stringify({ id: tenantId, settings: visibilitySettings })
        });
        appSettings = { ...(result.settings || appSettings), ...visibilitySettings };
        updateVisibility(appSettings);
      }
    } catch (error) {
      updateVisibility(previousSettings);
      throw error;
    }
  }, [tenants]);

  const saveIndependentSupplies = useCallback(async (profile, supplies) => {
    const tenantId = profile?.sedeId || profile?.id;
    if (!tenantId || !profile?.id || !Array.isArray(supplies)) {
      throw new Error('No se pudo identificar el perfil o la lista de insumos.');
    }
    if (supabaseConfigured) {
      await requestStaffApi('/api/tenants/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          id: tenantId,
          settings: { independentSupplies: { [profile.id]: supplies } }
        })
      });
    } else {
      saveProfileOverride(profile.authUserId || profile.id, { independent_supplies: supplies });
    }
    setPerfilesIndependientes(current => current.map(item => (
      item.id === profile.id ? { ...item, independentSupplies: supplies } : item
    )));
  }, []);

  const exitoLogin = useCallback((userObj) => {
    sessionStorage.removeItem(DEVELOPER_INSPECTION_SESSION_KEY);
    setUsuarioAutenticado(userObj);
    setTenantVistaDesarrolladorId(null);
    setPerfilVistaDesarrolladorId(null);
    setBarberoVistaDesarrolladorId(null);
    setDeveloperInspectionSession(null);
    setActiveRole(userObj.role);
    setIsLoginOpen(false);
    setUsernameInput('');
    setPasswordInput('');
  }, []);

  const persistUserProfileFields = useCallback(async (profile, fields) => {
    let profileId = null;
    let remoteError = null;
    if (supabaseConfigured) {
      try {
        profileId = await ensureSupabaseProfileId(profile);
      } catch (error) {
        remoteError = error;
      }
    }

    let localError = null;
    try {
      saveProfileOverride(profileId || profile?.id, fields);
    } catch (error) {
      localError = error;
    }

    if (supabaseConfigured) {
      if (!profileId && !remoteError) {
        remoteError = new Error('No se encontró el perfil de Supabase por id, entidad o nombre de usuario.');
      } else if (profileId && !remoteError) {
        const { data, error } = await supabase
          .from('user_profiles')
          .update(normalizeUserProfileFields(fields))
          .eq('id', profileId)
          .select('id')
          .maybeSingle();
        if (error) remoteError = error;
        else if (!data) remoteError = new Error(`Supabase no confirmó los cambios del perfil ${profileId}.`);
      }
    }

    const clientFields = {
      independent_warning_until: 'independentWarningUntil',
      show_chair_rent: 'showChairRent',
      chair_rent_type: 'chairRentType',
      chair_rent_value: 'chairRentValue',
      barber_supplies: 'barberSupplies',
      barber_self_management: 'barberSelfManagement',
      personal_goals: 'personalGoals',
      out_of_hours_paused: 'outOfHoursPaused',
      show_plan_info: 'showPlanInfo',
      ui_mode: 'uiMode'
    };
    const mappedFields = Object.entries(fields).reduce((mapped, [key, value]) => ({
      ...mapped,
      [clientFields[key] || key]: value
    }), {});
    if (profileId) mappedFields.authUserId = profileId;
    const profileIds = new Set([
      profileId,
      profile?.authUserId,
      profile?.user_id,
      profile?.userId,
      profile?.profile_id,
      profile?.profileId
    ].filter(Boolean));
    const matchesProfile = account => (
      profileIds.has(account.authUserId)
      || profileIds.has(account.user_id)
      || profileIds.has(account.userId)
      || profileIds.has(account.profile_id)
      || profileIds.has(account.profileId)
      || account.id === profile?.id
    );
    setBarberos(current => current.map(account => matchesProfile(account) ? { ...account, ...mappedFields } : account));
    setPerfilesIndependientes(current => current.map(account => matchesProfile(account) ? { ...account, ...mappedFields } : account));

    if (remoteError) {
      return {
        persistedRemotely: false,
        warning: localError
          ? `No se guardó en Supabase ni en este navegador: ${remoteError.message}; ${localError.message}`
          : `No se pudo sincronizar con Supabase; quedó guardado solo en este navegador: ${remoteError.message}`
      };
    }
    if (localError) {
      return { persistedRemotely: Boolean(supabaseConfigured), warning: `No se pudo guardar una copia local: ${localError.message}` };
    }
    return {
      persistedRemotely: Boolean(supabaseConfigured),
      warning: supabaseConfigured ? '' : 'Guardado solo en este navegador.'
    };
  }, []);

  const updateTenantSelfManagementPermission = useCallback(async (tenantId, enabled) => {
    const tenant = tenants.find(item => item.id === tenantId);
    if (!tenant) throw new Error('No se encontró la sede para actualizar el permiso de autogestión.');
    const enabledValue = enabled === true;
    let appSettings = { ...(tenant.app_settings || {}), barberSelfManagementEnabled: enabledValue };

    if (supabaseConfigured) {
      const { data: currentTenant, error: readError } = await supabase
        .from('tenants')
        .select('app_settings')
        .eq('id', tenantId)
        .maybeSingle();
      if (readError) throw readError;
      if (!currentTenant) throw new Error('Supabase no encontró la sede que se va a actualizar.');
      appSettings = {
        ...(currentTenant.app_settings || {}),
        barberSelfManagementEnabled: enabledValue
      };
      const { data, error } = await supabase
        .from('tenants')
        .update({ app_settings: appSettings })
        .eq('id', tenantId)
        .select('app_settings')
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('Supabase no confirmó el cambio del permiso de autogestión.');
      appSettings = data.app_settings || appSettings;
    }

    let localError = null;
    try {
      const savedPermissions = readTenantSelfManagementPermissions();
      localStorage.setItem(TENANT_SELF_MANAGEMENT_STORAGE_KEY, JSON.stringify({
        ...savedPermissions,
        [tenantId]: enabledValue
      }));
    } catch (error) {
      localError = error;
    }
    setTenants(current => current.map(item => item.id === tenantId
      ? {
        ...item,
        app_settings: appSettings,
        barberSelfManagementEnabled: enabledValue
      }
      : item));
    if (localError) {
      throw new Error(supabaseConfigured
        ? `El permiso se guardó en Supabase, pero no en este navegador: ${localError.message}`
        : `No se pudo guardar el permiso en este navegador: ${localError.message}`);
    }
  }, [tenants]);

  const updateBarberSelfManagementPermission = useCallback(async (barber, enabled) => {
    const tenant = tenants.find(item => item.id === barber.sedeId);
    if (tenant?.barberSelfManagementEnabled !== true) {
      throw new Error('El desarrollador no habilitó el permiso de autogestión para esta sede.');
    }
    const enabledValue = enabled === true;
    let profileId = barber.authUserId || barber.user_id || barber.userId || barber.profile_id || barber.profileId;

    if (supabaseConfigured) {
      if (!profileId) profileId = await resolveSupabaseProfileId(barber);
      if (!profileId) throw new Error('No se encontró el perfil de Supabase de este barbero.');
      const { data, error } = await supabase.rpc('set_barber_self_management_for_tenant', {
        target_profile_id: profileId,
        new_enabled: enabledValue
      });
      if (error) throw error;
      if (data !== true) throw new Error('Supabase no confirmó el permiso del barbero.');
    }

    const savedState = barber.barberSelfManagement && typeof barber.barberSelfManagement === 'object'
      ? barber.barberSelfManagement
      : readSelfManagementTimer(profileId || barber.id);
    const nextState = { ...savedState, enabled: enabledValue };
    let localError = null;
    try {
      saveProfileOverride(profileId || barber.id, { barber_self_management: nextState });
    } catch (error) {
      localError = error;
    }
    setBarberos(current => current.map(item => item.id === barber.id
      ? { ...item, barberSelfManagement: nextState }
      : item));
    if (localError) {
      throw new Error(supabaseConfigured
        ? `El permiso se guardó en Supabase, pero no en este navegador: ${localError.message}`
        : localError.message);
    }
  }, [tenants]);

  const redeemAccountSubscription = useCallback(async (code, target) => {
    if (!supabaseConfigured || !supabase) throw new Error('El canje de PIN requiere una conexión configurada con Supabase.');
    if (!platformDeveloperConfig) throw new Error('No se pudo verificar el modo seguro; el canje quedó bloqueado.');
    const result = await redeemActivationCode(supabase, {
      code,
      targetId: target.targetId,
      targetKind: target.targetKind,
      actor: {
        id: usuarioAutenticado?.id,
        display_name: usuarioAutenticado?.nombre,
        username: usuarioAutenticado?.username,
        role: usuarioAutenticado?.perfilRole || usuarioAutenticado?.role
      },
      developerConfig: platformDeveloperConfig
    });
    const accountPatch = {
      subscription_expires_at: result.subscriptionExpiresAt,
      autoSubscriptionLocked: evaluateAutoSubscriptionLock(
        result.account,
        platformDeveloperConfig,
        Date.now()
      )
    };
    const updateAccount = (account) => account?.id === target.targetId
      ? { ...account, ...accountPatch }
      : account;

    if (target.targetKind === 'tenant') {
      setTenants(current => current.map(updateAccount));
    } else {
      setBarberos(current => current.map(updateAccount));
      setPerfilesIndependientes(current => current.map(updateAccount));
    }
    setUsuarioAutenticado(current => current && ({
      ...current,
      tenantObj: target.targetKind === 'tenant' ? updateAccount(current.tenantObj) : current.tenantObj,
      barberoObj: target.targetKind === 'booking_entity' ? updateAccount(current.barberoObj) : current.barberoObj,
      perfilIndepObj: target.targetKind === 'booking_entity' ? updateAccount(current.perfilIndepObj) : current.perfilIndepObj
    }));
    return result;
  }, [platformDeveloperConfig, usuarioAutenticado]);

  const crearCitaDesdePanel = useCallback(async (appointment, entityId) => {
    if (supabaseConfigured) {
      if (!entityId) throw new Error('No se pudo identificar al barbero para guardar el registro.');
      await requestStaffApi('/api/appointments/create', {
        method: 'POST',
        body: JSON.stringify({
          appointmentId: appointment.id,
          entityId,
          customerName: appointment.cliente,
          serviceName: appointment.servicio,
          appointmentDate: appointment.fecha,
          appointmentTime: appointment.hora,
          price: appointment.precio,
          status: appointment.estado === 'completada' ? 'completed' : 'confirmed'
        })
      });
    }
    setCitas(current => [{ ...appointment, bookingEntityId: entityId }, ...current]);
  }, []);

  const recibirCitaRealtime = useCallback((row) => {
    const entity = barberos.find(item => item.id === row.booking_entity_id)
      || perfilesIndependientes.find(item => item.id === row.booking_entity_id);
    const appointment = {
      id: row.id,
      cliente: row.customer_name,
      barbero: entity?.nombre || entity?.propietario || entity?.nombreBarberia || 'Barbero',
      servicio: row.service_name,
      fecha: row.appointment_date,
      hora: row.appointment_time,
      precio: Number(row.price),
      estado: row.status === 'completed' ? 'completada' : row.status === 'cancelled' ? 'cancelada' : 'confirmada',
      metodoPago: 'efectivo',
      establecimientoId: row.tenant_id,
      bookingEntityId: row.booking_entity_id,
      registradoEnApp: true,
      motivoCancelacion: row.cancellation_reason || null
    };
    setCitas(current => current.some(item => item.id === appointment.id)
      ? current.map(item => item.id === appointment.id ? { ...item, ...appointment } : item)
      : [appointment, ...current]);
  }, [barberos, perfilesIndependientes]);

  const actualizarCitaPersistida = useCallback(async (appointmentId, changes) => {
    if (supabaseConfigured) {
      const payload = { appointmentId };
      if (changes.estado !== undefined) payload.status = changes.estado;
      if (changes.bookingEntityId !== undefined) payload.bookingEntityId = changes.bookingEntityId;
      if (changes.motivoCancelacion !== undefined) payload.cancellationReason = changes.motivoCancelacion;
      await requestStaffApi('/api/appointments/update', {
        method: 'PATCH',
        body: JSON.stringify(payload)
      });
    }
    setCitas(current => current.map(appointment => (
      appointment.id === appointmentId ? { ...appointment, ...changes } : appointment
    )));
  }, []);

  const eliminarCitaPersistida = useCallback(async (appointmentId) => {
    if (supabaseConfigured) {
      await requestStaffApi(`/api/appointments/update?id=${encodeURIComponent(appointmentId)}`, {
        method: 'DELETE'
      });
    }
    setCitas(current => current.filter(appointment => appointment.id !== appointmentId));
  }, []);

  const iniciarSesionDeCuenta = useCallback((userObj, cuenta, nombreCuenta) => {
    if (cuentaBloqueada(cuenta)) {
      exitoLogin({
        ...userObj,
        perfilRole: userObj.role,
        role: 'cuenta_bloqueada',
        cuentaSuspendida: true,
        manualAccessBlocked: Boolean(
          userObj.manualAccessBlocked || cuenta.accessDisabled || cuenta.bloqueadoDesarrollador
        ),
        cuentaNombre: nombreCuenta
      });
      return;
    }
    exitoLogin(userObj);
  }, [exitoLogin]);

  const cargarSesionSupabase = useCallback(async (session) => {
    setPlatformDeveloperConfig(null);
    setDeveloperConfigError('');
    const { data: profile, error: profileError } = await supabase
      .from('user_profiles')
      .select('*')
      .eq('id', session.user.id)
      .maybeSingle();
    if (profileError) throw profileError;
    if (!profile) throw new Error('Tu cuenta no tiene un perfil de acceso configurado. Contacta al desarrollador.');
    if (profile.disabled_at) throw new Error('Esta cuenta tiene un bloqueo manual del desarrollador. La suscripción y los registros se conservan; contacta al desarrollador para desbloquearla.');
    let developerConfig = null;
    let isDeveloper = isDeveloperAccount(profile, session.user.email, null);
    try {
      developerConfig = await loadDeveloperConfig(supabase);
      if (developerConfig) {
        const heartbeat = await checkDeveloperHeartbeat(
          supabase,
          developerConfig,
          profile,
          session.user.email
        );
        developerConfig = heartbeat.config;
        isDeveloper = heartbeat.isDeveloper;
      }
      setDeveloperConfigError('');
    } catch (error) {
      setDeveloperConfigError(`No se pudo verificar el control del desarrollador: ${error.message}`);
    }
    setPlatformDeveloperConfig(developerConfig);
    const activityResult = await requestStaffApi('/api/staff/credentials', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'activity' })
    });

    const tenantQuery = isDeveloper
      ? supabase.from('tenants').select('*').order('created_at')
      : supabase.from('tenants').select('*').eq('id', profile.tenant_id).maybeSingle();
    const { data: tenantData, error: tenantError } = await tenantQuery;
    if (tenantError) throw tenantError;
    const tenantRows = isDeveloper ? tenantData || [] : tenantData ? [tenantData] : [];
    if (!isDeveloper && tenantRows.length === 0) {
      throw new Error('La barbería vinculada a esta cuenta no existe en Supabase.');
    }

    const entityQuery = supabase.from('booking_entities').select('*');
    const scopedEntityQuery = isDeveloper
      ? entityQuery
      : profile.role === 'admin'
        ? entityQuery.eq('tenant_id', profile.tenant_id)
        : entityQuery.eq('id', profile.entity_id);
    const { data: entityRows, error: entityError } = await scopedEntityQuery;
    if (entityError) throw entityError;

    const { data: staffProfiles, error: staffError } = await supabase
      .from('user_profiles')
      .select('*');
    if (staffError) throw staffError;
    const profilesByUserId = new Map((staffProfiles || []).map(item => [item.id, item]));
    const localSelfManagementPermissions = readTenantSelfManagementPermissions();
    const mapTenant = (tenant) => {
      const adminProfile = (staffProfiles || []).find(item => item.role === 'admin' && item.tenant_id === tenant.id);
      const adminLocalProfile = adminProfile?.id
        ? readProfileOverrides()[adminProfile.id] || {}
        : {};
      const tenantEntitySettings = (entityRows || []).find(item => item.tenant_id === tenant.id && item.entity_type === 'barber');
      const tenantMembership = tenant.app_settings?.saasMembership || {};
      const lastActiveAt = adminProfile?.id === profile.id
        ? activityResult.lastActiveAt
        : adminProfile?.last_active_at || adminProfile?.created_at || null;
      return {
        id: tenant.id,
        entityType: tenant.entity_type,
        codigoPublico: tenant.public_code,
        nombreBarberia: tenant.name,
        estadoLicencia: tenant.license_status === 'active' ? 'Activa' : 'Pausada',
        bloqueadoDesarrollador: tenant.developer_blocked,
        expiresAt: tenant.expires_at,
        subscription_expires_at: tenant.subscription_expires_at,
        auto_expiration_exempt: tenant.auto_expiration_exempt,
        quick_turn_enabled: tenant.quick_turn_enabled === true,
        autoSubscriptionLocked: evaluateAutoSubscriptionLock(tenant, developerConfig),
        isIndefinite: Boolean(tenant.is_indefinite),
        diasRestantes: diasSuscripcionRestantes({
          expiresAt: tenant.expires_at,
          isIndefinite: tenant.is_indefinite
        }),
        lastActiveAt,
        createdAt: adminProfile?.created_at || tenant.created_at,
        passwordChangedAt: adminProfile?.password_changed_at || adminProfile?.created_at || null,
        agendaPausada: false,
        mensajePausaGeneral: MENSAJE_PAUSA_SEDE,
        globalTimer: { ...TURNOS_DISPONIBLES },
        app_settings: tenant.app_settings || {},
        bookingBlackouts: tenant.booking_blackouts || [],
        logo: tenant.app_settings?.logo || '',
        barberSupplies: adminProfile?.barber_supplies
          ?? adminLocalProfile.barber_supplies
          ?? tenant.barber_supplies
          ?? tenant.barberSupplies
          ?? [],
        dueno: adminProfile?.display_name || '',
        authUserId: adminProfile?.id,
        accessDisabled: Boolean(adminProfile?.disabled_at),
        barberSelfManagementEnabled: typeof tenant.app_settings?.barberSelfManagementEnabled === 'boolean'
          ? tenant.app_settings.barberSelfManagementEnabled
          : typeof tenant.barberSelfManagementEnabled === 'boolean'
            ? tenant.barberSelfManagementEnabled
            : localSelfManagementPermissions[tenant.id] === true,
        profilePhoto: tenant.app_settings?.profilePhotos?.[adminProfile?.id]
          || adminLocalProfile.profile_photo
          || '',
        showPlanInfo: tenantMembership.showPlanInfo ?? tenantEntitySettings?.show_plan_info ?? false,
        uiMode: tenantMembership.uiMode || tenantEntitySettings?.ui_mode || 'full',
        membershipProfile: tenantMembership.profile || (tenantMembership.uiMode === 'basic' ? 'basic' : 'personal'),
        ...(tenantMembership.modules ? { modules: normalizeSaasModules(tenantMembership.modules) } : {}),
        maxBarbers: Number(tenantMembership.maxBarbers ?? tenantEntitySettings?.max_barbers) || 4,
        priceCop: Number(tenantMembership.priceCop ?? tenantEntitySettings?.price_cop) || 0,
        saasPlanId: tenantMembership.saasPlanId || tenantEntitySettings?.saas_plan_id || '',
        membershipPlanName: tenantMembership.saasPlanName || tenantEntitySettings?.saas_plan_name || ''
      };
    };
    const mappedTenants = tenantRows.map(mapTenant);
    const mappedEntities = (entityRows || []).map(entity => {
      const staff = profilesByUserId.get(entity.user_id);
      const localProfile = readProfileOverrides()[entity.user_id] || {};
      const entityTenant = tenantRows.find(tenant => tenant.id === entity.tenant_id);
      const tenantMembership = entityTenant?.app_settings?.saasMembership || {};
      return {
        id: entity.id,
        entityId: entity.id,
        profile_id: staff?.id,
        profileUsername: staff?.username,
        username: staff?.username || staff?.display_name || entity.name,
        nombre: entity.name,
        propietario: staff?.display_name || entity.name,
        nombreBarberia: entity.name,
        especialidad: 'Barbero Profesional',
        estado: 'Activo',
        active: true,
        active: entity.active,
        pausado: !entity.active,
        accessBlocked: entity.access_blocked,
        esBarberoAdministrador: staff?.role === 'admin',
        outOfHoursPaused: Boolean(staff?.out_of_hours_paused ?? entity.out_of_hours_paused),
        independentWarningUntil: staff?.independent_warning_until ?? localProfile.independent_warning_until ?? null,
        showChairRent: Boolean(staff?.show_chair_rent ?? localProfile.show_chair_rent ?? false),
        chairRentType: staff?.chair_rent_type ?? localProfile.chair_rent_type ?? 'monthly',
        chairRentValue: Number(staff?.chair_rent_value ?? localProfile.chair_rent_value) || 0,
        barberSupplies: staff?.barber_supplies
          ?? staff?.barberSupplies
          ?? localProfile.barber_supplies
          ?? localProfile.barberSupplies
          ?? [],
        personalGoals: staff?.personal_goals ?? localProfile.personal_goals ?? [],
        profilePhoto: entityTenant?.app_settings?.profilePhotos?.[staff?.id]
          || localProfile.profile_photo
          || '',
        barberSelfManagement: localProfile.barber_self_management
          && typeof localProfile.barber_self_management === 'object'
          ? localProfile.barber_self_management
          : {
            ...readSelfManagementTimer(entity.user_id),
            enabled: staff?.barber_self_management === true
          },
        showPlanInfo: tenantMembership.showPlanInfo ?? entity.show_plan_info ?? false,
        uiMode: tenantMembership.uiMode || entity.ui_mode || 'full',
        membershipProfile: tenantMembership.profile || (tenantMembership.uiMode === 'basic' ? 'basic' : 'personal'),
        ...(tenantMembership.modules ? { modules: normalizeSaasModules(tenantMembership.modules) } : {}),
        app_settings: entityTenant?.app_settings || {},
        maxBarbers: Number(tenantMembership.maxBarbers ?? entity.max_barbers) || 4,
        priceCop: Number(tenantMembership.priceCop ?? entity.price_cop) || 0,
        saasPlanId: tenantMembership.saasPlanId || entity.saas_plan_id || '',
        membershipPlanName: tenantMembership.saasPlanName || entity.saas_plan_name || '',
        independentSuppliesEnabled: typeof tenantMembership.independentSuppliesEnabled === 'boolean'
          ? tenantMembership.independentSuppliesEnabled
          : getSaasPlanComponents({ name: tenantMembership.saasPlanName || entity.saas_plan_name }, 'independent').suppliesEnabled,
        independentSupplies: [],
        estadoLicencia: entityTenant?.license_status === 'active' ? 'Activa' : 'Pausada',
        bloqueadoDesarrollador: Boolean(entityTenant?.developer_blocked),
        authUserId: entity.user_id || staff?.id,
        accessDisabled: Boolean(staff?.disabled_at),
        expiresAt: entity.expires_at,
        subscription_expires_at: entity.subscription_expires_at,
        auto_expiration_exempt: entity.auto_expiration_exempt,
        quick_turn_enabled: entityTenant?.quick_turn_enabled === true,
        autoSubscriptionLocked: evaluateAutoSubscriptionLock(entity, developerConfig),
        isIndefinite: Boolean(entity.is_indefinite),
        lastActiveAt: entity.last_active_at
          || (staff?.id === profile.id ? activityResult.lastActiveAt : staff?.last_active_at)
          || staff?.created_at
          || entity.created_at
          || null,
        createdAt: staff?.created_at || entity.created_at,
        passwordChangedAt: staff?.password_changed_at || entity.password_changed_at || staff?.created_at || null,
        email: staff?.id === profile.id ? session.user.email || '' : staff?.email || '',
        isLocked: entity.access_blocked
          || cicloDePagoVencido({
            expiresAt: entity.expires_at,
            isIndefinite: entity.is_indefinite
          })
          || evaluateAutoSubscriptionLock(entity, developerConfig),
        billingCycleDays: Number(entity.billing_cycle_days) || 30,
        billingCycleStartedAt: entity.billing_cycle_started_at,
        claveAcceso: '',
        sedeId: entity.tenant_id,
        logo: entity.entity_type === 'independent'
          ? tenantRows.find(tenant => tenant.id === entity.tenant_id)?.app_settings?.independentLogos?.[entity.id] || ''
          : '',
        esIndependiente: entity.entity_type === 'independent'
      };
    });

    setTenants(mappedTenants);
    setBarberos(mappedEntities.filter(entity => !entity.esIndependiente));
    setPerfilesIndependientes(mappedEntities.filter(entity => entity.esIndependiente).map(entity => ({
      ...entity,
      nombreBarberia: entity.nombre,
      propietario: entity.propietario,
      serviciosPropios: []
    })));

    const appointmentQuery = supabase.from('appointments').select('*').order('created_at', { ascending: false });
    const scopedAppointments = isDeveloper
      ? appointmentQuery
      : profile.role === 'admin'
        ? appointmentQuery.eq('tenant_id', profile.tenant_id)
        : appointmentQuery.eq('booking_entity_id', profile.entity_id);
    const { data: appointmentRows, error: appointmentError } = await scopedAppointments;
    if (appointmentError) throw appointmentError;
    const entityNames = new Map(mappedEntities.map(entity => [entity.id, entity.nombre]));
    setCitas((appointmentRows || []).map(appointment => ({
      id: appointment.id,
      cliente: appointment.customer_name,
      barbero: entityNames.get(appointment.booking_entity_id) || 'Barbero',
      servicio: appointment.service_name,
      fecha: appointment.appointment_date,
      hora: appointment.appointment_time,
      precio: Number(appointment.price),
      estado: appointment.status === 'completed' ? 'completada' : appointment.status === 'cancelled' ? 'cancelada' : 'confirmada',
      metodoPago: 'efectivo',
      establecimientoId: appointment.tenant_id,
      bookingEntityId: appointment.booking_entity_id,
      registradoEnApp: true,
      motivoCancelacion: appointment.cancellation_reason || null
    })));

    if (isDeveloper) {
      exitoLogin({
        id: profile.id,
        username: profile.username || session.user.email,
        nombre: profile.display_name,
        role: 'superadmin',
        email: session.user.email || '',
        isCoDeveloper: profile.is_co_developer === true
      });
      return;
    }

    const tenant = mappedTenants.find(item => item.id === profile.tenant_id);
    if (tenant && cuentaBloqueada({
      ...tenant,
      accessDisabled: profile.role === 'admin' ? tenant.accessDisabled : false
    })) {
      const localRole = profile.role === 'barber' ? 'barbero' : profile.role === 'independent' ? 'barbero_independiente' : 'admin';
      iniciarSesionDeCuenta({
        id: profile.id,
        username: profile.username || session.user.email,
        nombre: profile.display_name,
        role: localRole
      }, tenant, tenant.nombreBarberia);
      return;
    }

    const entity = mappedEntities.find(item => item.id === profile.entity_id);
    if (['barber', 'independent'].includes(profile.role) && entity && barberoAccesoBloqueado(entity)) {
      const localRole = profile.role === 'barber' ? 'barbero' : 'barbero_independiente';
      const entityUser = profile.role === 'barber'
        ? { barberoObj: entity }
        : { perfilIndepObj: entity };
      iniciarSesionDeCuenta({
        id: profile.id,
        username: profile.username || session.user.email,
        nombre: profile.display_name,
        role: localRole,
        manualAccessBlocked: Boolean(entity.accessBlocked || entity.accessDisabled),
        ...entityUser
      }, { estadoLicencia: 'Pausada', diasRestantes: 0 }, tenant?.nombreBarberia || 'la barbería');
      return;
    }
    if (profile.role === 'admin') {
      iniciarSesionDeCuenta({
        id: profile.id,
        username: profile.username || session.user.email,
        nombre: profile.display_name,
        role: 'admin',
        tenantObj: tenant
      }, tenant, tenant.nombreBarberia);
    } else if (profile.role === 'barber' && entity) {
      iniciarSesionDeCuenta({
        id: profile.id,
        username: profile.username || session.user.email,
        nombre: profile.display_name,
        role: 'barbero',
        barberoObj: entity
      }, tenant, tenant.nombreBarberia);
    } else if (profile.role === 'independent' && entity) {
      iniciarSesionDeCuenta({
        id: profile.id,
        username: profile.username || session.user.email,
        nombre: profile.display_name,
        role: 'barbero_independiente',
        perfilIndepObj: entity
      }, tenant, tenant.nombreBarberia);
    } else {
      throw new Error('El perfil no tiene un establecimiento o barbero asociado.');
    }
  }, [exitoLogin, iniciarSesionDeCuenta]);

  useEffect(() => {
    if (!supabaseConfigured || !supabase) return undefined;
    let active = true;
    supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return;
      if (error) {
        setLoginError('No se pudo restaurar la sesión. Inicia sesión nuevamente.');
        return;
      }
      if (data.session) {
        cargarSesionSupabase(data.session).catch(async (sessionError) => {
          if (!active) return;
          setLoginError(sessionError.message || 'No se pudo cargar el perfil de acceso.');
          const { error: signOutError } = await supabase.auth.signOut();
          if (signOutError) console.error('Could not clear invalid Supabase session:', signOutError.message);
          setIsLoginOpen(true);
        });
      }
    });
    const { data: authListener } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT' && active) {
        setUsuarioAutenticado(null);
        setActiveRole('cliente');
        setPlatformDeveloperConfig(null);
        setDeveloperConfigError('');
      }
    });
    return () => {
      active = false;
      authListener.subscription.unsubscribe();
    };
  }, [cargarSesionSupabase]);

  const handleLoginSubmit = async (e) => {
    e.preventDefault();
    setLoginError('');

    const u = usernameInput.trim().toLowerCase();
    const p = passwordInput;

    if (supabaseConfigured) {
      try {
        const { data, error } = await supabase.auth.signInWithPassword({ email: u, password: p });
        if (error) throw error;
        await cargarSesionSupabase(data.session);
      } catch (error) {
        const { error: signOutError } = await supabase.auth.signOut();
        if (signOutError) console.error('Could not clear failed Supabase session:', signOutError.message);
        setLoginError(error.message || 'No se pudo iniciar sesión.');
      }
      return;
    }

    if (!localAuthAllowed) {
      setLoginError('La autenticación segura no está configurada en esta versión. Contacta al administrador.');
      return;
    }

    const localPassword = p.trim();
    if (u === superAdminCreds.username.toLowerCase() && localPassword === superAdminCreds.password) {
      exitoLogin({ username: superAdminCreds.username, nombre: superAdminCreds.nombre, role: 'superadmin' });
      return;
    }

    const tenantEncontrado = tenants.find(t => (t.usernameAdmin || 'admin').toLowerCase() === u && (t.passwordAdmin || 'admin123') === localPassword);
    if (tenantEncontrado || (u === credencialesAdmin.username.toLowerCase() && localPassword === credencialesAdmin.password)) {
      const tObj = tenantEncontrado || tenantPrincipal;
      const usuarioAdmin = { username: tObj.usernameAdmin || credencialesAdmin.username, nombre: `Administrador (${tObj.nombreBarberia})`, role: 'admin', tenantObj: tObj };
      iniciarSesionDeCuenta(usuarioAdmin, tObj, tObj.nombreBarberia);
      return;
    }

    const indepEncontrado = perfilesIndependientes.find(pi => pi.username.toLowerCase() === u && pi.clave === localPassword);
    if (indepEncontrado) {
      const usuarioIndependiente = { username: indepEncontrado.username, nombre: indepEncontrado.propietario, role: 'barbero_independiente', perfilIndepObj: indepEncontrado };
      iniciarSesionDeCuenta(usuarioIndependiente, indepEncontrado, indepEncontrado.nombreBarberia);
      return;
    }

    const barberoEncontrado = barberos.find(b => b.username.toLowerCase() === u && b.claveAcceso === localPassword);

    if (barberoEncontrado) {
      if (barberoEncontrado.estado === 'Inactivo') {
        setLoginError('Su usuario se encuentra inactivo.');
        return;
      }
      if (cicloDePagoVencido(barberoEncontrado)) {
        setLoginError('La suscripción de esta cuenta venció. El desarrollador debe asignar o renovar el plan.');
        return;
      }
      if (barberoAccesoAnulado(barberoEncontrado)) {
        setLoginError('La cuenta está bloqueada. Solo el administrador puede volver a activarla.');
        return;
      }
      const usuarioBarbero = {
        username: barberoEncontrado.username, 
        nombre: barberoEncontrado.nombre, 
        role: 'barbero',
        barberoObj: barberoEncontrado
      };
      const sedeBarbero = tenants.find(t => t.id === barberoEncontrado.sedeId);
      iniciarSesionDeCuenta(usuarioBarbero, sedeBarbero, sedeBarbero?.nombreBarberia || 'la barbería');
      return;
    }

    setLoginError('Credenciales incorrectas. Verifique usuario y contraseña.');
  };

  const handleCerrarSesion = () => {
    if (supabaseConfigured && supabase) {
      supabase.auth.signOut().then(({ error }) => {
        if (error) setLoginError('No se pudo cerrar la sesión de forma segura.');
      });
    }
    setPlatformDeveloperConfig(null);
    setDeveloperConfigError('');
    sessionStorage.removeItem(DEVELOPER_INSPECTION_SESSION_KEY);
    setUsuarioAutenticado(null);
    setTenantVistaDesarrolladorId(null);
    setPerfilVistaDesarrolladorId(null);
    setBarberoVistaDesarrolladorId(null);
    setDeveloperInspectionSession(null);
    setActiveRole('cliente');
  };

  const beginDeveloperInspection = (targetKind, target) => {
    const inspectionSession = {
      originalUser: usuarioAutenticado,
      originalRole: activeRole,
      targetKind,
      targetId: target.id,
      targetName: target.nombreBarberia || target.nombre || target.propietario || target.username || target.id,
      startedAt: new Date().toISOString()
    };
    sessionStorage.setItem(DEVELOPER_INSPECTION_SESSION_KEY, JSON.stringify(inspectionSession));
    setDeveloperInspectionSession(inspectionSession);
  };

  const returnToDeveloper = () => {
    if (!developerInspectionSession) return;
    sessionStorage.removeItem(DEVELOPER_INSPECTION_SESSION_KEY);
    setUsuarioAutenticado(developerInspectionSession.originalUser);
    setTenantVistaDesarrolladorId(null);
    setPerfilVistaDesarrolladorId(null);
    setBarberoVistaDesarrolladorId(null);
    setDeveloperInspectionSession(null);
    setActiveRole(developerInspectionSession.originalRole || 'superadmin');
  };

  const handleCambioSeleccion = (e) => {
    const val = e.target.value;
     
    if (val === 'cliente') {
      if (cuentaSesionBloqueada) return;
      setActiveRole('cliente');
      return;
    }

    if (val === 'login_general') {
      setUsernameInput('');
      setPasswordInput('');
      setLoginError('');
      setIsLoginOpen(true);
      return;
    }
  };

  return (
    <div style={{ backgroundColor: '#020617', color: '#f8fafc', minHeight: '100vh', display: 'flex', flexDirection: 'column', width: '100%', overflowX: 'hidden' }}>
      <header style={{ backgroundColor: '#0f172a', borderBottom: '1px solid #f59e0b', padding: '12px 16px', position: 'sticky', top: 0, zIndex: 40, width: '100%', boxSizing: 'border-box' }}>
        <div style={{ maxWidth: '1280px', margin: '0 auto', display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <div style={{ padding: '6px', backgroundColor: 'rgba(245, 158, 11, 0.1)', border: '1px solid #f59e0b', borderRadius: '8px' }}>
              <Scissors style={{ width: '20px', height: '20px', color: '#fbbf24' }} />
            </div>
            <div>
              <h1 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: '#fbbf24', letterSpacing: '0.03em' }}>
                {(devConfig.nombrePlataforma || 'GOL CUT BARBER').toUpperCase()}
              </h1>
              <p style={{ margin: 0, fontSize: '10px', color: '#94a3b8' }}>Gestión, Agenda y Control SaaS</p>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', width: '100%', justifyContent: 'space-between', maxWidth: '720px' }}>
            {!cuentaSesionBloqueada && (
              <>
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px', backgroundColor: '#020617', border: '1px solid #f59e0b', borderRadius: '6px', padding: '4px 8px' }}>
              <Clock style={{ width: '14px', height: '14px', color: '#fbbf24' }} />
              <select 
                value={slotDuration} 
                onChange={(e) => setSlotDuration(Number(e.target.value))}
                style={{ backgroundColor: 'transparent', color: '#fbbf24', fontSize: '11px', border: 'none', cursor: 'pointer', fontWeight: 'bold' }}
              >
                <option value={30} style={{ backgroundColor: '#0f172a' }}>Citas c/ 30 min</option>
                <option value={60} style={{ backgroundColor: '#0f172a' }}>Citas c/ 1 hora</option>
              </select>
            </div>

            <select
              value={activeRole === 'cliente' ? 'cliente' : 'login_general'}
              onChange={handleCambioSeleccion}
              style={{ flex: 1, backgroundColor: '#020617', border: '1px solid #f59e0b', color: '#f8fafc', fontSize: '11px', padding: '6px 8px', borderRadius: '6px', cursor: 'pointer', fontWeight: 600 }}
            >
              <option value="cliente">📱 Vista: Cliente (Reservas / Móvil)</option>
              <option value="login_general">🔐 Ingreso Administrativo / Profesional (Login)</option>
            </select>
              </>
            )}

            {usuarioAutenticado ? (
              <>
                {isDeveloperInspecting && (
                  <>
                    <div
                      role="status"
                      aria-label="Modo Espejo activo"
                      style={{ display: 'flex', flexDirection: 'column', gap: '2px', padding: '6px 9px', backgroundColor: '#431407', border: '1px solid #fb923c', borderRadius: '6px' }}
                    >
                      <strong style={{ color: '#fdba74', fontSize: '10px' }}>MODO ESPEJO · {developerInspectionSession.targetName}</strong>
                      <span style={{ color: '#fed7aa', fontSize: '9px' }}>Inspección auditada: {developerInspectionSession.targetName}</span>
                      <span style={{ color: '#fff7ed', fontSize: '9px' }}>Datos conectados; no es un entorno aislado. Los cambios guardados pueden afectar datos reales.</span>
                    </div>
                    <button
                      type="button"
                      onClick={returnToDeveloper}
                      style={{ backgroundColor: '#1d4ed8', color: '#fff', border: '1px solid #60a5fa', padding: '6px 10px', borderRadius: '6px', fontSize: '11px', fontWeight: 'bold', cursor: 'pointer' }}
                    >
                      Volver a Desarrollador
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={handleCerrarSesion}
                  style={{ backgroundColor: '#881337', color: '#fda4af', border: '1px solid #f43f5e', padding: '6px 10px', borderRadius: '6px', fontSize: '11px', fontWeight: 'bold', cursor: 'pointer' }}
                >
                  Salir ({usuarioAutenticado.nombre.split(' ')[0]})
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setIsLoginOpen(true)}
                style={{ backgroundColor: '#f59e0b', color: '#020617', border: 'none', padding: '6px 12px', borderRadius: '6px', fontSize: '11px', fontWeight: 'bold', cursor: 'pointer' }}
              >
                Ingresar
              </button>
            )}
          </div>
        </div>
      </header>

      <InstallApp />

      {(platformSettingsError || developerConfigError || tenantSettingsError || (!supabaseConfigured && process.env.NODE_ENV === 'production' && 'Configura Supabase antes de habilitar los inicios de sesión en producción.')) && (
        <div role="alert" style={{ backgroundColor: '#7f1d1d', color: '#fecaca', padding: '8px 16px', fontSize: '12px', textAlign: 'center' }}>
          {platformSettingsError || developerConfigError || tenantSettingsError || 'Configura Supabase antes de habilitar los inicios de sesión en producción.'}
        </div>
      )}
      {platformDeveloperConfig?.dev_safe_mode_triggered === true && (
        <div role="alert" style={{ backgroundColor: '#78350f', color: '#fde68a', padding: '8px 16px', fontSize: '12px', textAlign: 'center' }}>
          Modo seguro del desarrollador activo: se suspenden nuevos canjes y cobros de plataforma. Los datos existentes se conservan.
        </div>
      )}

      <PlatformNoticeBanner
        tenantId={platformNoticeTenantId}
        userId={platformNoticeUserId}
        barberId={barberNoticeAudience?.id}
        barberUserId={barberNoticeAudience?.user_id || barberNoticeAudience?.authUserId}
        barberUsername={barberNoticeAudience?.username}
        barberName={barberNoticeAudience?.nombre}
      />
      {appActivityError && <p role="alert" style={{ maxWidth: '1280px', width: 'calc(100% - 32px)', margin: '0 auto 8px', boxSizing: 'border-box', backgroundColor: '#7f1d1d', color: '#fecaca', borderRadius: '6px', padding: '8px', fontSize: '11px' }}>{appActivityError}</p>}

      <main style={{ maxWidth: '1280px', width: '100%', margin: '0 auto', padding: '16px', flex: 1, boxSizing: 'border-box' }}>
        {cuentaSesionBloqueada ? (
          <VistaCuentaBloqueada
            usuario={usuarioAutenticado}
            suscripcionVencida={suscripcionSesionVencida}
            manualAccessBlocked={cuentaSesionBloqueadaManualmente}
            devConfig={devConfig}
            developerConfig={platformDeveloperConfig}
            renewalTarget={renewalTarget}
            subscriptionExpiresAt={renewalSubscriptionExpiresAt}
            currentTime={currentTime}
            onRedeemSubscription={redeemAccountSubscription}
            onCerrarSesion={handleCerrarSesion}
          />
        ) : independentWarningExpired ? (
          <section role="alert" style={{ maxWidth: '560px', margin: '40px auto', padding: '24px', textAlign: 'center', backgroundColor: '#0f172a', border: '1px solid #ef4444', borderRadius: '14px' }}>
            <AlertTriangle style={{ width: '42px', height: '42px', color: '#f87171', margin: '0 auto 12px' }} />
            <h2 style={{ color: '#fecaca', fontSize: '18px', margin: '0 0 8px' }}>Aviso de transición vencido</h2>
            <p style={{ color: '#cbd5e1', fontSize: '12px', lineHeight: 1.6 }}>
              El plazo para regularizar este aviso terminó. El acceso operativo está pausado por esta condición independiente; no cambia el pago de silla ni el bloqueo del administrador.
            </p>
            <a href={`https://wa.me/${devConfig?.whatsappSoporte || '573001234567'}?text=${encodeURIComponent(`Hola, soy ${usuarioAutenticado?.barberoObj?.nombre || 'barbero'} y deseo regularizar mi aviso independiente.`)}`} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', backgroundColor: '#059669', color: '#fff', textDecoration: 'none', padding: '10px 14px', borderRadius: '7px', fontWeight: 'bold', fontSize: '12px' }}>
              <MessageCircle style={{ width: '15px', height: '15px' }} /> Solicitar regularización / paso a Independiente
            </a>
            <button type="button" onClick={handleCerrarSesion} style={{ display: 'block', margin: '12px auto 0', backgroundColor: '#334155', color: '#fff', border: 0, borderRadius: '6px', padding: '8px 12px', cursor: 'pointer' }}>Salir</button>
          </section>
        ) : (
          <>
        {activeRole === 'cliente' && (
          <VistaCliente 
            barberos={barberos} 
            tenants={tenants}
            perfilesIndependientes={perfilesIndependientes}
            servicios={servicios} 
            citas={citas} 
            setCitas={setCitas} 
            incentivos={incentivos}
            slotDuration={slotDuration}
            devConfig={devConfig}
          />
        )}

        {activeRole === 'barbero' && (
          <VistaBarbero
            barberoActual={barberoParaVista}
            citas={citas} 
            onCrearCita={crearCitaDesdePanel}
            onActualizarCita={actualizarCitaPersistida}
            onEliminarCita={eliminarCitaPersistida}
            servicios={servicios} 
            onCerrarSesion={handleCerrarSesion} 
            devConfig={devConfig}
            platformDeveloperConfig={platformDeveloperConfig}
            onRedeemSubscription={redeemAccountSubscription}
            renewalTarget={renewalTarget}
            licenciaVencida={isDeveloperView ? false : cuentaBloqueada({ ...sedeBarberoParaVista, accessDisabled: false })}
            uiMode={sedeBarberoParaVista?.uiMode || 'full'}
            outOfHoursPaused={isDeveloperView ? false : Boolean(barberoSesionActual?.outOfHoursPaused)}
            independentWarningUntil={independentWarningUntil}
            currentTime={currentTime}
            onSaveProfileFields={persistUserProfileFields}
            incentivos={incentivos}
            activeRole={activeRole}
            isDeveloperView={isDeveloperView}
            tenantPrincipal={tenantPrincipal}
            tenants={tenants}
            onAppointmentReceived={recibirCitaRealtime}
          />
        )}

        {activeRole === 'barbero_independiente' && (
          <VistaBarberoIndependiente 
            perfilIndependiente={perfilIndependienteActual}
            setPerfilesIndependientes={setPerfilesIndependientes}
            perfilesIndependientes={perfilesIndependientes}
            tenants={tenants}
            citas={citas}
            onCrearCita={crearCitaDesdePanel}
            onActualizarCita={actualizarCitaPersistida}
            onEliminarCita={eliminarCitaPersistida}
            onCerrarSesion={handleCerrarSesion}
            devConfig={devConfig}
            platformDeveloperConfig={platformDeveloperConfig}
            onRedeemSubscription={redeemAccountSubscription}
            currentTime={currentTime}
            activeRole={activeRole}
            isDeveloperView={isDeveloperView}
            showPlanInfo={Boolean(perfilIndependienteActual?.showPlanInfo)}
            onSaveProfileFields={persistUserProfileFields}
            onSaveLogo={saveIndependentLogo}
            onSaveSupplies={saveIndependentSupplies}
            onAppointmentReceived={recibirCitaRealtime}
          />
        )}

        {(activeRole === 'admin' || usuarioAutenticado?.role === 'admin') && (
          <VistaAdmin 
            usuario={usuarioAutenticado || { nombre: 'Administrador' }} 
            tenantActualParaAdmin={tenantActualParaAdmin}
            citas={citas} 
            onActualizarCita={actualizarCitaPersistida}
            onEliminarCita={eliminarCitaPersistida}
            onCrearCita={crearCitaDesdePanel}
            currentTime={currentTime}
            barberos={barberos} 
            setBarberos={setBarberos} 
            productos={productos}
            setProductos={setProductos}
            servicios={servicios}
            setServicios={setServicios}
            devConfig={devConfig}
            platformDeveloperConfig={platformDeveloperConfig}
            onRedeemSubscription={redeemAccountSubscription}
            onToggleBarberSelfManagement={updateBarberSelfManagementPermission}
            licenciaVencida={usuarioAutenticado?.role === 'superadmin' ? false : cuentaBloqueada(tenantActualParaAdmin)}
            showPlanInfo={Boolean(tenantActualParaAdmin?.showPlanInfo)}
            membershipPlanName={tenantActualParaAdmin?.membershipPlanName || ''}
            membershipPriceCop={tenantActualParaAdmin?.priceCop || 0}
            membershipMaxBarbers={tenantActualParaAdmin?.maxBarbers || 4}
            membershipExpiresAt={tenantActualParaAdmin?.expiresAt}
            incentivos={incentivos}
            setIncentivos={setIncentivos}
            credencialesAdmin={credencialesAdmin}
            setCredencialesAdmin={setCredencialesAdmin}
            tenantPrincipal={tenantPrincipal}
            setTenants={setTenants}
            tenants={tenants}
            agendaPausadaSede={(tenantActualParaAdmin?.bookingBlackouts || []).some(blackout => (
              blackout.date === fechaLocalIso() && blackout.shift === 'Día completo'
            ))}
            bookingBlackouts={tenantActualParaAdmin?.bookingBlackouts || []}
            setBookingBlackouts={async (bookingBlackouts) => {
              if (supabaseConfigured) {
                await requestStaffApi('/api/tenants/update', {
                  method: 'PATCH',
                  body: JSON.stringify({ id: tenantActualParaAdmin?.id, bookingBlackouts })
                });
              }
              setTenants(actuales => actuales.map(t => t.id === tenantActualParaAdmin?.id ? { ...t, bookingBlackouts } : t));
            }}
            chairFeeConfig={chairFeeConfig}
            setChairFeeConfig={setChairFeeConfig}
            logo={tenantLogo}
            onLogoChange={async (logo) => {
              if (supabaseConfigured) {
                await requestStaffApi('/api/tenants/settings', {
                  method: 'PATCH',
                  body: JSON.stringify({ id: tenantActualParaAdmin?.id, settings: { logo } })
                });
              }
              setTenantLogo(logo);
              setTenants(current => current.map(tenant => tenant.id === tenantActualParaAdmin?.id
                ? { ...tenant, logo }
                : tenant));
            }}
          />
        )}

        {activeRole === 'superadmin' && (
          <VistaSuperAdmin 
            usuarioAutenticado={usuarioAutenticado}
            platformDeveloperConfig={platformDeveloperConfig}
            setPlatformDeveloperConfig={setPlatformDeveloperConfig}
            currentTime={currentTime}
            citas={citas}
            setCitas={setCitas}
            devConfig={devConfig} 
            setDevConfig={setDevConfig}
            onToggleTenantSelfManagement={updateTenantSelfManagementPermission}
            guardarConfiguracionPlataforma={guardarConfiguracionPlataforma}
            barberos={barberos}
            setBarberos={setBarberos}
            tenants={tenants}
            setTenants={setTenants}
            perfilesIndependientes={perfilesIndependientes}
            setPerfilesIndependientes={setPerfilesIndependientes}
            onSaveProfileFields={persistUserProfileFields}
            onToggleDeveloperAccount={saveDeveloperAccountVisibility}
            setActiveRole={setActiveRole}
            incentivos={incentivos}
            setIncentivos={setIncentivos}
            credencialesAdmin={credencialesAdmin}
            setCredencialesAdmin={setCredencialesAdmin}
            superAdminCreds={superAdminCreds}
            setSuperAdminCreds={setSuperAdminCreds}
            setTenantVistaDesarrolladorId={setTenantVistaDesarrolladorId}
            setPerfilVistaDesarrolladorId={setPerfilVistaDesarrolladorId}
            setBarberoVistaDesarrolladorId={setBarberoVistaDesarrolladorId}
            onBeginInspection={beginDeveloperInspection}
            setPlatformSettingsError={setPlatformSettingsError}
          />
        )}
          </>
        )}
      </main>

      {isLoginOpen && (
        <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(2, 6, 23, 0.85)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50, padding: '16px' }}>
          <div style={{ backgroundColor: '#0f172a', border: '1px solid #f59e0b', borderRadius: '16px', maxWidth: '380px', width: '100%', padding: '20px', position: 'relative', boxSizing: 'border-box' }}>
            <button 
              type="button"
              onClick={() => setIsLoginOpen(false)}
              style={{ position: 'absolute', top: '12px', right: '12px', color: '#94a3b8', background: 'none', border: 'none', cursor: 'pointer', fontSize: '18px' }}
            >
              ✕
            </button>
            <div style={{ textAlign: 'center', marginBottom: '16px' }}>
              <div style={{ width: '40px', height: '40px', backgroundColor: 'rgba(245, 158, 11, 0.1)', border: '1px solid #f59e0b', borderRadius: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 8px auto' }}>
                <Lock style={{ width: '20px', height: '20px', color: '#fbbf24' }} />
              </div>
              <h3 style={{ margin: 0, color: '#fbbf24', fontSize: '18px', fontWeight: 'bold' }}>Ingreso Seguro Obligatorio</h3>
              <p style={{ margin: '4px 0 0 0', fontSize: '11px', color: '#94a3b8' }}>
                Ingrese sus credenciales de acceso para continuar
              </p>
            </div>

            {loginError && (
              <div style={{ marginBottom: '12px', padding: '8px', backgroundColor: 'rgba(136, 19, 55, 0.6)', border: '1px solid #f43f5e', borderRadius: '6px', color: '#fda4af', fontSize: '11px', textAlign: 'center' }}>
                {loginError}
              </div>
            )}

            <form onSubmit={handleLoginSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>
                  {supabaseConfigured ? 'Correo electrónico' : 'Usuario'}
                </label>
                <input
                  type={supabaseConfigured ? 'email' : 'text'}
                  value={usernameInput}
                  onChange={(e) => setUsernameInput(e.target.value)}
                  placeholder={supabaseConfigured ? 'correo@ejemplo.com' : 'Ej: admin, elkin, independiente'}
                  autoComplete="username"
                  style={{ width: '100%', backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '6px', padding: '8px', color: '#f8fafc', fontSize: '13px', boxSizing: 'border-box' }}
                  required
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>Contraseña</label>
                <input
                  type="password"
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="••••••••"
                  autoComplete="current-password"
                  style={{ width: '100%', backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '6px', padding: '8px', color: '#f8fafc', fontSize: '13px', boxSizing: 'border-box' }}
                  required
                />
              </div>
              <button
                type="submit"
                style={{ backgroundColor: '#f59e0b', color: '#020617', fontWeight: 'bold', padding: '10px', borderRadius: '6px', fontSize: '13px', border: 'none', cursor: 'pointer', marginTop: '4px' }}
              >
                Validar Sesión
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function CodigoBusqueda({ codigo }) {
  const [copiado, setCopiado] = useState(false);

  const copiarCodigo = async () => {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('El navegador no permite copiar al portapapeles. Selecciona y copia el código manualmente.');
      }
      await navigator.clipboard.writeText(codigo);
      setCopiado(true);
    } catch (error) {
      alert(error.message || 'No se pudo copiar el código de búsqueda.');
    }
  };

  if (!codigo) return null;

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginTop: '8px', padding: '8px 10px', backgroundColor: '#020617', border: '1px solid rgba(245, 158, 11, 0.35)', borderRadius: '8px', width: 'fit-content' }}>
      <span style={{ color: '#cbd5e1', fontSize: '11px' }}>Código de búsqueda para clientes:</span>
      <strong style={{ color: '#fbbf24', fontSize: '13px', letterSpacing: '0.04em' }}>{codigo}</strong>
      <button
        type="button"
        onClick={copiarCodigo}
        aria-label={`Copiar código de búsqueda ${codigo}`}
        style={{ backgroundColor: '#f59e0b', color: '#020617', border: 'none', borderRadius: '5px', padding: '5px 8px', fontSize: '10px', fontWeight: 'bold', cursor: 'pointer' }}
      >
        {copiado ? 'Copiado' : 'Copiar'}
      </button>
      {copiado && <span role="status" style={{ color: '#34d399', fontSize: '10px' }}>Código copiado.</span>}
      <DirectBookingLinkButton codigo={codigo} />
    </div>
  );
}

function DirectBookingLinkButton({ codigo }) {
  const [copiado, setCopiado] = useState(false);
  const timeoutRef = useRef(null);

  useEffect(() => () => window.clearTimeout(timeoutRef.current), []);

  const copiarLink = async () => {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('El navegador no permite copiar al portapapeles. Selecciona y copia el enlace manualmente.');
      }
      const url = new URL(window.location.href);
      url.search = '';
      url.hash = '';
      url.searchParams.set('sede', codigo);
      await navigator.clipboard.writeText(url.toString());
      setCopiado(true);
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = window.setTimeout(() => setCopiado(false), 2000);
    } catch (error) {
      alert(error.message || 'No se pudo copiar el enlace directo.');
    }
  };

  if (!codigo) return null;

  return (
    <>
      <button
        type="button"
        onClick={copiarLink}
        aria-label={`Copiar link directo ${codigo}`}
        style={{ backgroundColor: '#334155', color: '#fff', border: 'none', borderRadius: '5px', padding: '5px 8px', fontSize: '10px', fontWeight: 'bold', cursor: 'pointer' }}
      >
        Copiar link directo
      </button>
      {copiado && <span role="status" style={{ color: '#34d399', fontSize: '10px' }}>Link copiado</span>}
    </>
  );
}

function LogoUploader({ nombre, logo, onChange }) {
  const handleFileChange = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      await onChange(await leerLogo(file));
    } catch (error) {
      alert(error.message || 'No se pudo cargar el logo.');
    } finally {
      event.target.value = '';
    }
  };

  const handleRemove = async () => {
    try {
      await onChange('');
    } catch (error) {
      alert(error.message || 'No se pudo quitar el logo.');
    }
  };

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginTop: '10px', padding: '10px', backgroundColor: '#020617', border: '1px solid rgba(245, 158, 11, 0.3)', borderRadius: '8px', width: 'fit-content', maxWidth: '100%', boxSizing: 'border-box' }}>
      {logo ? (
        <img src={logo} alt={`Logo de ${nombre}`} style={{ width: '64px', height: '64px', objectFit: 'contain', borderRadius: '8px', backgroundColor: '#fff', padding: '4px', boxSizing: 'border-box' }} />
      ) : (
        <div aria-label={`Espacio para logo de ${nombre}`} style={{ width: '64px', height: '64px', display: 'grid', placeItems: 'center', border: '1px dashed #64748b', borderRadius: '8px', color: '#94a3b8', fontSize: '10px', textAlign: 'center' }}>Logo</div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
        <strong style={{ color: '#cbd5e1', fontSize: '11px' }}>Logo de {nombre}</strong>
        <label style={{ color: '#fbbf24', fontSize: '11px', cursor: 'pointer' }}>
          {logo ? 'Cambiar logo' : 'Cargar logo'}
          <input type="file" accept="image/png,image/jpeg,image/webp" aria-label={`Cargar logo de ${nombre}`} onChange={handleFileChange} style={{ display: 'block', marginTop: '4px', maxWidth: '190px', fontSize: '10px' }} />
        </label>
        {logo && <button type="button" onClick={handleRemove} style={{ width: 'fit-content', padding: '4px 8px', backgroundColor: '#334155', color: '#fda4af', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '10px' }}>Quitar logo</button>}
        <span style={{ color: '#64748b', fontSize: '9px' }}>PNG, JPG o WebP · máximo 120 KB</span>
      </div>
    </div>
  );
}

function VistaCuentaBloqueada({ usuario, suscripcionVencida, manualAccessBlocked, devConfig, developerConfig, renewalTarget, subscriptionExpiresAt, currentTime, onRedeemSubscription, onCerrarSesion }) {
  const numeroSoporte = devConfig?.whatsappSoporte || '573001234567';
  const mensaje = `Hola, necesito ayuda para activar la cuenta de ${usuario?.cuentaNombre || 'mi barbería'}.`;
  const urlWhatsapp = `https://wa.me/${numeroSoporte}?text=${encodeURIComponent(mensaje)}`;
  const guideRole = {
    admin: 'admin',
    barbero: 'barber',
    barbero_independiente: 'independent'
  }[usuario?.perfilRole || usuario?.role];

  return (
    <div style={{ backgroundColor: '#0f172a', border: '1px solid #f43f5e', borderRadius: '16px', padding: '24px', textAlign: 'center', maxWidth: '520px', margin: '40px auto' }}>
      <AlertTriangle style={{ width: '48px', height: '48px', color: '#f43f5e', margin: '0 auto 12px auto' }} />
      <h2 style={{ color: '#f43f5e', margin: '0 0 8px 0', fontSize: '20px' }}>
        {manualAccessBlocked ? 'Cuenta bloqueada manualmente' : suscripcionVencida ? 'Suscripción vencida' : 'Cuenta temporalmente bloqueada'}
      </h2>
      <p style={{ color: '#cbd5e1', fontSize: '13px', margin: '0 0 16px 0', lineHeight: '1.5' }}>
        {manualAccessBlocked
          ? 'El desarrollador bloqueó manualmente el acceso a esta cuenta. La fecha de suscripción y los registros se conservan; el desarrollador puede desbloquearla sin renovarla.'
          : suscripcionVencida
          ? `La suscripción de ${usuario?.cuentaNombre || 'esta cuenta'} venció. El desarrollador debe asignar o renovar el plan.`
          : `${usuario?.cuentaNombre || 'Esta cuenta'} no puede usar las funciones de la plataforma. Contacta al desarrollador para solicitar la activación.`}
      </p>
      {renewalTarget && (
        <SubscriptionRenewalPanel
          targetId={renewalTarget.targetId}
          targetKind={renewalTarget.targetKind}
          developerConfig={developerConfig}
          onRedeem={onRedeemSubscription}
          subscriptionExpiresAt={subscriptionExpiresAt}
          currentTime={currentTime}
          visible={guideRole === 'admin' || guideRole === 'independent'}
        />
      )}
      {guideRole && guideRole !== 'barber' && <RoleGuide role={guideRole} />}
      <div style={{ display: 'flex', justifyContent: 'center', gap: '8px', flexWrap: 'wrap' }}>
        <a href={urlWhatsapp} target="_blank" rel="noopener noreferrer" style={{ backgroundColor: '#059669', color: '#fff', textDecoration: 'none', padding: '10px 16px', borderRadius: '8px', fontSize: '12px', fontWeight: 'bold', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <MessageCircle style={{ width: '16px', height: '16px' }} /> Solicitar activación por WhatsApp
        </a>
        <button type="button" onClick={onCerrarSesion} style={{ backgroundColor: '#334155', color: '#fff', border: 'none', padding: '10px 16px', borderRadius: '8px', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer' }}>
          Cerrar sesión
        </button>
      </div>
    </div>
  );
}

function MembershipInfoCard({ planName, priceCop, expiresAt, maxBarbers, supportUrl }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <section style={{ backgroundColor: '#0f172a', border: '1px solid #3b82f6', borderRadius: '10px', padding: '12px' }}>
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(current => !current)} style={{ background: 'none', border: 0, color: '#93c5fd', fontWeight: 'bold', cursor: 'pointer', padding: 0 }}>
        Mi Membresía Actual {expanded ? '−' : '+'}
      </button>
      {expanded && (
        <div style={{ marginTop: '10px', color: '#cbd5e1', fontSize: '11px' }}>
          <p style={{ margin: '4px 0' }}>Plan: <strong>{planName || 'Plan personalizado'}</strong></p>
          <p style={{ margin: '4px 0' }}>Precio acordado: <strong>{new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(Number(priceCop) || 0)}</strong></p>
          <p style={{ margin: '4px 0' }}>Vencimiento: <strong>{expiresAt ? new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium' }).format(new Date(expiresAt)) : 'Indefinido'}</strong></p>
          <p style={{ margin: '4px 0' }}>Barberos incluidos: <strong>{Number(maxBarbers) || 4}</strong></p>
          {supportUrl && <a href={supportUrl} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-block', marginTop: '6px', color: '#6ee7b7' }}>Contactar soporte</a>}
        </div>
      )}
    </section>
  );
}

function PlatformNoticeBanner({ tenantId, userId, barberId, barberUserId, barberUsername, barberName }) {
  const [notices, setNotices] = useState([]);
  const [error, setError] = useState('');
  const [dismissedIds, setDismissedIds] = useState([]);

  useEffect(() => {
    setNotices([]);
    setDismissedIds([]);
    setError('');
    if (!supabaseConfigured) return undefined;
    let active = true;
    supabase
      .from('platform_notices')
      .select('*')
      .eq('is_active', true)
      .order('created_at', { ascending: false })
      .then(({ data, error: queryError }) => {
        if (queryError) throw queryError;
        if (!active) return;
        const audience = { tenantId, userId, barberId, barberUserId, barberUsername, barberName };
        setNotices((data || []).filter(notice => isPlatformNoticeForAudience(notice, audience)));
        setError('');
      })
      .catch(queryError => {
        if (active) setError(queryError.message || 'No se pudieron cargar los avisos de plataforma.');
      });
    return () => {
      active = false;
    };
  }, [tenantId, userId, barberId, barberUserId, barberUsername, barberName]);

  const colors = {
    info: { border: '#3b82f6', text: '#bfdbfe' },
    warning: { border: '#f59e0b', text: '#fde68a' },
    urgent: { border: '#ef4444', text: '#fecaca' }
  };
  const visibleNotices = notices.filter(notice => !dismissedIds.includes(notice.id));

  return (
    <div style={{ display: 'grid', gap: '8px', marginBottom: visibleNotices.length || error ? '12px' : 0 }}>
      {visibleNotices.map(notice => {
        const color = colors[notice.level] || colors.info;
        return (
          <aside key={notice.id} role="status" style={{ backgroundColor: '#0f172a', border: `1px solid ${color.border}`, borderRadius: '8px', padding: '10px 12px', color: color.text }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px' }}>
              <div>
                <strong style={{ fontSize: '12px' }}>{notice.title}</strong>
                <p style={{ margin: '4px 0 0', fontSize: '11px' }}>{notice.message}</p>
              </div>
              <button type="button" aria-label={`Cerrar aviso: ${notice.title}`} onClick={() => setDismissedIds(current => [...current, notice.id])} style={{ alignSelf: 'flex-start', border: 0, background: 'transparent', color: color.text, cursor: 'pointer' }}>×</button>
            </div>
          </aside>
        );
      })}
      {error && <p role="alert" style={{ margin: 0, padding: '8px', backgroundColor: '#7f1d1d', color: '#fecaca', borderRadius: '6px', fontSize: '11px' }}>{error}</p>}
    </div>
  );
}

function VistaCliente({ barberos, tenants, perfilesIndependientes, servicios, citas, setCitas, incentivos, slotDuration, devConfig }) {
  const [modo, setModo] = useState('programada');
  const [nombre, setNombre] = useState('');
  const [fechaNac, setFechaNac] = useState('');
  const [codigoBusqueda, setCodigoBusqueda] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('sede') || params.get('codigo') || '';
  });
  const [errorCodigo, setErrorCodigo] = useState('');
  const [errorReserva, setErrorReserva] = useState('');
  const [guardandoReserva, setGuardandoReserva] = useState(false);
  const [tipoSeleccionCliente, setTipoSeleccionCliente] = useState('');
  const [estActual, setEstActual] = useState(null);
  const [entidadesPublicas, setEntidadesPublicas] = useState([]);

  const esIndependienteEst = tipoSeleccionCliente === 'independiente';

  const barberosFiltrados = useMemo(() => (
    esIndependienteEst
      ? estActual ? [{
        id: supabaseConfigured ? entidadesPublicas[0]?.id : estActual.id,
        nombre: `${estActual.propietario || estActual.nombreBarberia} (${estActual.nombreBarberia})`,
        especialidad: 'Barbero Autónomo',
        esIndependiente: true
      }] : []
      : (supabaseConfigured
        ? entidadesPublicas.filter(entity => entity.entity_type === 'barber' && entity.active).map(entity => ({
          id: entity.id,
          nombre: entity.name,
          especialidad: 'Barbero Profesional'
        }))
        : barberos.filter(b => (!b.sedeId || b.sedeId === estActual?.id) && !b.pausado && !b.isLocked))
  ), [esIndependienteEst, estActual, barberos, entidadesPublicas]);

  const serviciosFiltrados = useMemo(() => (
    esIndependienteEst && estActual?.serviciosPropios
      ? estActual.serviciosPropios
      : estActual?.servicios?.length ? estActual.servicios : servicios
  ), [esIndependienteEst, estActual, servicios]);

  const [barbero, setBarbero] = useState('');
  const [servicio, setServicio] = useState('');
  const hoyStr = fechaLocalIso();
  const [fecha, setFecha] = useState(hoyStr);
  const [hora, setHora] = useState('08:00 AM');

  const cargarCatalogoPublico = async (codigo) => {
    const response = await fetch(`/api/public/catalog?code=${encodeURIComponent(codigo)}`);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se encontró el establecimiento.');

    const tenant = result.tenant;
    const publicTenantIsActive = publicCatalogTenantIsActive(tenant);
    setEstActual({
      id: tenant.id,
      codigoPublico: tenant.public_code,
      nombreBarberia: tenant.name,
      propietario: result.entities?.[0]?.owner_name || tenant.name,
      estadoLicencia: publicTenantIsActive ? 'Activa' : 'Pausada',
      diasRestantes: publicTenantIsActive ? 30 : 0,
      bloqueadoDesarrollador: Boolean(tenant.developer_blocked),
      agendaPausada: false,
      globalTimer: { ...TURNOS_DISPONIBLES },
      bookingBlackouts: result.bookingBlackouts || [],
      logo: result.logo_url || result.logo || '',
      serviciosPropios: result.independentServices || [],
      servicios: result.services || []
    });
    setTipoSeleccionCliente(tenant.entity_type === 'independent' ? 'independiente' : 'sede');
    setEntidadesPublicas(result.entities || []);
    setErrorCodigo('');
    setErrorReserva('');
    setCitaCreada(null);
  };

  const buscarEstablecimiento = async (e) => {
    if (e) e.preventDefault();
    const codigo = codigoBusqueda.trim().toLowerCase();
    if (supabaseConfigured) {
      try {
        await cargarCatalogoPublico(codigo);
      } catch (error) {
        setEstActual(null);
        setTipoSeleccionCliente('');
        setEntidadesPublicas([]);
        setErrorCodigo(error.message || 'No encontramos una sede o un barbero con ese código.');
      }
      return;
    }

    const sedeEncontrada = tenants.find(t => String(t.codigoPublico || t.id).toLowerCase() === codigo);
    const independienteEncontrado = perfilesIndependientes.find(pi => String(pi.codigoPublico || pi.id).toLowerCase() === codigo);

    if (sedeEncontrada) {
      setEstActual(sedeEncontrada);
      setTipoSeleccionCliente('sede');
      setErrorCodigo('');
      setCitaCreada(null);
      return;
    }

    if (independienteEncontrado) {
      setEstActual(independienteEncontrado);
      setTipoSeleccionCliente('independiente');
      setErrorCodigo('');
      setCitaCreada(null);
      return;
    }

    setEstActual(null);
    setTipoSeleccionCliente('');
    setErrorCodigo('No encontramos una sede o un barbero con ese código. Verifícalo e inténtalo de nuevo.');
  };

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const codigoInicial = params.get('sede') || params.get('codigo');
    if (!codigoInicial) return;
    const codigo = codigoInicial.trim().toLowerCase();
    if (supabaseConfigured) {
      cargarCatalogoPublico(codigo).catch(error => {
        setErrorCodigo(error.message || 'No encontramos una sede o un barbero con ese código.');
      });
      return;
    }
    const sedeInicial = tenants.find(t => String(t.codigoPublico || t.id).toLowerCase() === codigo);
    const independienteInicial = perfilesIndependientes.find(pi => String(pi.codigoPublico || pi.id).toLowerCase() === codigo);

    if (sedeInicial) {
      setEstActual(sedeInicial);
      setTipoSeleccionCliente('sede');
    } else if (independienteInicial) {
      setEstActual(independienteInicial);
      setTipoSeleccionCliente('independiente');
    }
  }, [tenants, perfilesIndependientes]);

  useEffect(() => {
    if (barberosFiltrados.length > 0) {
      setBarbero(supabaseConfigured ? barberosFiltrados[0].id : barberosFiltrados[0].nombre);
    } else {
      setBarbero('');
    }
    if (serviciosFiltrados.length > 0) {
      setServicio(serviciosFiltrados[0].nombre);
    } else {
      setServicio('');
    }
  }, [barberosFiltrados, serviciosFiltrados]);
   
  const [citaCreada, setCitaCreada] = useState(null);

  const incCumple = incentivos.find(i => i.tipo === 'cumpleanos' && i.activo);

  const cierresFechaSeleccionada = (estActual?.bookingBlackouts || []).filter(cierre => cierre.date === fecha);
  const horasDisponibles = useMemo(() => HORAS_DISPONIBLES.filter(h => {
    const [horaTexto, periodo] = h.split(' ');
    const horaNumerica = Number(horaTexto.split(':')[0]);
    const turno = periodo === 'AM' || horaNumerica === 12 ? 'Mañana' : horaNumerica < 6 ? 'Tarde' : 'Noche';
    return !cierresFechaSeleccionada.some(cierre => cierre.shift === 'Día completo' || cierre.shift === turno);
  }), [cierresFechaSeleccionada]);

  useEffect(() => {
    if (horasDisponibles.length > 0 && !horasDisponibles.includes(hora)) {
      setHora(horasDisponibles[0]);
    }
  }, [horasDisponibles, hora]);

  const esCumpleanos = () => {
    if (!fechaNac) return false;
    const hoy = new Date();
    const nac = new Date(fechaNac);
    return hoy.getDate() === nac.getDate() && hoy.getMonth() === nac.getMonth();
  };

  const handleReserva = async (e) => {
    e.preventDefault();
    if (!estActual || cuentaBloqueada(estActual) || !nombre.trim() || !barbero || (modo === 'programada' && !horasDisponibles.includes(hora))) return;
    setErrorReserva('');
    const servObj = serviciosFiltrados.find(s => s.nombre === servicio);
    const cumple = esCumpleanos();
    let precioFinal = servObj ? servObj.precio : 25000;

    if (cumple && incCumple) {
      const desc = (precioFinal * (incCumple.porcentaje || 10)) / 100;
      precioFinal = precioFinal - desc;
    }

    const selectedBarber = supabaseConfigured
      ? barberosFiltrados.find(item => item.id === barbero)?.nombre
      : barbero;
    const nueva = {
      id: 'c' + Date.now(),
      cliente: nombre.trim(),
      barbero: selectedBarber || barbero,
      servicio: servicio || 'Corte Estándar',
      fecha: modo === 'qr_walkin' ? hoyStr : fecha,
      hora: modo === 'qr_walkin' ? 'Atención Inmediata (QR)' : hora,
      precio: precioFinal,
      estado: 'confirmada',
      metodoPago: 'efectivo',
      establecimientoId: estActual.id,
      registradoEnApp: true,
      esCumpleanos: cumple && !!incCumple,
      motivoCancelacion: null
    };

    if (supabaseConfigured) {
      const selectedEntity = esIndependienteEst
        ? entidadesPublicas[0]
        : entidadesPublicas.find(entity => entity.id === barbero);
      if (!selectedEntity?.id) {
        setErrorReserva('No se pudo identificar al barbero para guardar la cita.');
        return;
      }

      nueva.id = `c${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setGuardandoReserva(true);
      try {
        const response = await fetch('/api/appointments/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            appointmentId: nueva.id,
            entityId: selectedEntity.id,
            customerName: nueva.cliente,
            serviceName: nueva.servicio,
            appointmentDate: nueva.fecha,
            appointmentTime: nueva.hora,
            price: nueva.precio,
            status: 'confirmed'
          })
        });
        const result = await response.json();
        const apiError = [result?.error, result?.message].find(message => (
          typeof message === 'string' && message.trim()
        ));
        if (!response.ok) throw new Error(apiError || 'No se pudo registrar la cita.');
        nueva.bookingEntityId = selectedEntity.id;
        setCitas(actuales => [nueva, ...actuales]);
        setCitaCreada(nueva);
        setNombre('');
      } catch (error) {
        setErrorReserva(error.message || 'La solicitud de cita no pudo completarse.');
      } finally {
        setGuardandoReserva(false);
      }
      return;
    }

    nueva.bookingEntityId = barberosFiltrados.find(item => item.nombre === barbero)?.id;
    setCitas(actuales => [nueva, ...actuales]);
    setCitaCreada(nueva);
    setNombre('');
  };

  const barberoSeleccionadoObj = supabaseConfigured
    ? barberosFiltrados.find(b => b.id === barbero)
    : barberos.find(b => b.nombre === barbero);
  const perfilIndepSeleccionadoObj = esIndependienteEst ? estActual : null;
  const nombreEstablecimientoActual = estActual
    ? esIndependienteEst ? `${estActual.nombreBarberia} - ${estActual.propietario}` : estActual.nombreBarberia
    : '';
  const codigoEstablecimientoActual = estActual ? estActual.codigoPublico || estActual.id : '';
  const panelBusqueda = (
    <div style={{ backgroundColor: '#0f172a', border: '1px solid #f59e0b', padding: '14px', borderRadius: '12px', boxSizing: 'border-box' }}>
      <label htmlFor="codigo-establecimiento" style={{ display: 'block', fontSize: '12px', color: '#fbbf24', marginBottom: '8px', fontWeight: 'bold' }}>
        Ingresa el código de la barbería o del barbero independiente
      </label>
      <form onSubmit={buscarEstablecimiento} style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <input
          id="codigo-establecimiento"
          type="text"
          value={codigoBusqueda}
          onChange={(e) => setCodigoBusqueda(e.target.value)}
          placeholder="Ejemplo: t1"
          aria-describedby={errorCodigo ? 'error-codigo-establecimiento' : undefined}
          style={{ flex: 1, minWidth: '180px', backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '6px', padding: '10px', color: '#f8fafc', fontSize: '13px' }}
          required
        />
        <button type="submit" style={{ backgroundColor: '#f59e0b', color: '#020617', border: 'none', borderRadius: '6px', padding: '10px 16px', fontWeight: 'bold', cursor: 'pointer' }}>
          Buscar
        </button>
      </form>
      {errorCodigo && <p id="error-codigo-establecimiento" role="alert" style={{ color: '#fda4af', fontSize: '11px', margin: '8px 0 0' }}>{errorCodigo}</p>}
      {estActual && (
        <p style={{ color: '#34d399', fontSize: '11px', margin: '8px 0 0' }}>
          Seleccionado: <strong>{nombreEstablecimientoActual}</strong> · Código: <strong>{codigoEstablecimientoActual}</strong>
        </p>
      )}
      {estActual?.logo && <img src={estActual.logo} alt={`Logo de ${nombreEstablecimientoActual}`} style={{ width: '72px', height: '72px', objectFit: 'contain', marginTop: '10px', padding: '4px', backgroundColor: '#fff', borderRadius: '8px', boxSizing: 'border-box' }} />}
    </div>
  );

  if (!supabaseConfigured && !localAuthAllowed) {
    return <p role="alert" style={{ color: '#fda4af', textAlign: 'center' }}>El sistema de reservas no está disponible hasta configurar Supabase.</p>;
  }

  if (!estActual) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', width: '100%', boxSizing: 'border-box' }}>
        <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', alignItems: 'center', gap: '20px', padding: '18px', background: 'linear-gradient(120deg, #0f172a, #172554)', border: '1px solid rgba(245, 158, 11, 0.35)', borderRadius: '14px', overflow: 'hidden' }}>
          <div>
            <p style={{ margin: '0 0 6px', color: '#fbbf24', fontSize: '11px', fontWeight: 'bold', letterSpacing: '0.12em' }}>ESTILO QUE SE NOTA</p>
            <h2 style={{ margin: '0 0 8px', color: '#f8fafc', fontSize: '24px' }}>Tu próximo corte empieza aquí.</h2>
            <p style={{ margin: 0, color: '#cbd5e1', fontSize: '12px', lineHeight: 1.6 }}>Encuentra tu barbería, elige tu servicio y reserva con tu barbero.</p>
          </div>
          <img src={`${process.env.PUBLIC_URL}/control-saas-logo.svg`} alt="Logotipo oficial de la plataforma Control SaaS" style={{ display: 'block', width: '100%', maxWidth: '320px', height: 'auto', objectFit: 'contain', margin: '0 auto' }} />
        </section>
        <div style={{ borderBottom: '1px solid rgba(245, 158, 11, 0.2)', paddingBottom: '12px' }}>
          <h2 style={{ fontSize: '20px', fontWeight: 'bold', color: '#fbbf24', margin: 0 }}>Módulo de Reservas</h2>
          <p style={{ color: '#94a3b8', fontSize: '12px', margin: '4px 0 0' }}>Busca directamente el establecimiento al que deseas asistir.</p>
        </div>
        {panelBusqueda}
      </div>
    );
  }

  const agendaPausada = Boolean(
    estActual.agendaPausada ||
    cierresFechaSeleccionada.some(cierre => cierre.shift === 'Día completo') ||
    (!esIndependienteEst && horasDisponibles.length === 0)
  );
  if (cuentaBloqueada(estActual) || agendaPausada) {
    const mensajeBloqueo = cuentaBloqueada(estActual)
      ? 'Este establecimiento no está aceptando reservas en este momento.'
      : esIndependienteEst ? estActual.mensajePausa : estActual.mensajePausaGeneral || MENSAJE_PAUSA_SEDE;
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', width: '100%', boxSizing: 'border-box' }}>
        {panelBusqueda}
        <div style={{ backgroundColor: '#0f172a', border: '1px solid #f43f5e', borderRadius: '16px', padding: '24px', textAlign: 'center', maxWidth: '500px', margin: '20px auto', width: '100%', boxSizing: 'border-box' }}>
          <AlertTriangle style={{ width: '48px', height: '48px', color: '#f43f5e', margin: '0 auto 12px auto' }} />
          <h3 style={{ color: '#f43f5e', margin: '0 0 8px 0', fontSize: '18px' }}>Agenda Temporalmente Suspendida</h3>
          <p style={{ color: '#cbd5e1', fontSize: '13px', margin: '0 0 16px 0', lineHeight: '1.5' }}>{mensajeBloqueo}</p>
        </div>
      </div>
    );
  }

  if ((barberoSeleccionadoObj && (barberoSeleccionadoObj.pausado || barberoSeleccionadoObj.isLocked)) || (perfilIndepSeleccionadoObj && (perfilIndepSeleccionadoObj.agendaPausada || perfilIndepSeleccionadoObj.estadoLicencia !== 'Activa'))) {
    const mensajeBarberoPausado = barberoSeleccionadoObj?.isLocked ? 'El barbero tiene sus permisos bloqueados temporalmente por ciclo de pago.' : barberoSeleccionadoObj?.pausado ? barberoSeleccionadoObj.mensajePausa : perfilIndepSeleccionadoObj?.mensajePausa;
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', width: '100%', boxSizing: 'border-box' }}>
        {panelBusqueda}
        <div style={{ borderBottom: '1px solid rgba(245, 158, 11, 0.2)', paddingBottom: '12px' }}>
          <h2 style={{ fontSize: '20px', fontWeight: 'bold', color: '#fbbf24', margin: 0 }}>Módulo de Reservas Móvil</h2>
        </div>
        <div style={{ backgroundColor: '#0f172a', border: '1px solid #f43f5e', borderRadius: '16px', padding: '24px', textAlign: 'center', maxWidth: '500px', margin: '20px auto', width: '100%', boxSizing: 'border-box' }}>
          <AlertTriangle style={{ width: '48px', height: '48px', color: '#f43f5e', margin: '0 auto 12px auto' }} />
          <h3 style={{ color: '#f43f5e', margin: '0 0 8px 0', fontSize: '18px' }}>Barbero No disponible hoy</h3>
          <p style={{ color: '#cbd5e1', fontSize: '13px', margin: '0 0 16px 0', lineHeight: '1.5' }}>{mensajeBarberoPausado}</p>
          <button type="button" onClick={() => setBarbero(supabaseConfigured ? barberosFiltrados[0]?.id || '' : barberosFiltrados[0]?.nombre || '')} style={{ backgroundColor: '#f59e0b', color: '#020617', border: 'none', padding: '8px 16px', borderRadius: '6px', fontWeight: 'bold', cursor: 'pointer', fontSize: '12px' }}>Seleccionar otro barbero</button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', width: '100%', boxSizing: 'border-box' }}>
      <div style={{ borderBottom: '1px solid rgba(245, 158, 11, 0.2)', paddingBottom: '12px' }}>
        <h2 style={{ fontSize: '20px', fontWeight: 'bold', color: '#fbbf24', margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Smartphone style={{ width: '22px', height: '22px' }} />
          Módulo de Reservas Móvil ({slotDuration === 30 ? 'Citas c/ 30 min' : 'Citas c/ 1 hora'})
        </h2>
        <p style={{ color: '#94a3b8', fontSize: '12px', margin: '4px 0 0 0' }}>Seleccione su lugar de preferencia para reservar de forma exclusiva</p>
      </div>

      {panelBusqueda}

      <div style={{ display: 'flex', gap: '8px', backgroundColor: '#0f172a', padding: '6px', borderRadius: '10px', border: '1px solid rgba(245, 158, 11, 0.3)' }}>
        <button
          type="button"
          onClick={() => { setModo('programada'); setCitaCreada(null); }}
          style={{ flex: 1, padding: '10px', backgroundColor: modo === 'programada' ? '#f59e0b' : 'transparent', color: modo === 'programada' ? '#020617' : '#fff', border: 'none', borderRadius: '6px', fontWeight: 'bold', cursor: 'pointer', fontSize: '11px' }}
        >
          📅 Cita Mes Actual
        </button>
        <button
          type="button"
          onClick={() => { setModo('qr_walkin'); setCitaCreada(null); }}
          style={{ flex: 1, padding: '10px', backgroundColor: modo === 'qr_walkin' ? '#f59e0b' : 'transparent', color: modo === 'qr_walkin' ? '#020617' : '#fff', border: 'none', borderRadius: '6px', fontWeight: 'bold', cursor: 'pointer', fontSize: '11px' }}
        >
          📱 QR Sede / Expreso
        </button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '16px', width: '100%' }}>
        <div style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.3)', borderRadius: '12px', padding: '16px', boxSizing: 'border-box' }}>
          <form onSubmit={handleReserva} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>Nombre Completo</label>
              <input
                type="text"
                value={nombre}
                onChange={(e) => setNombre(e.target.value)}
                placeholder="Ej: Carlos Andrés"
                style={{ width: '100%', backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '6px', padding: '10px', color: '#f8fafc', fontSize: '13px', boxSizing: 'border-box' }}
                required
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>Fecha de Nacimiento (Premio Cumpleaños 🎁)</label>
              <input
                type="date"
                value={fechaNac}
                onChange={(e) => setFechaNac(e.target.value)}
                style={{ width: '100%', backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '6px', padding: '10px', color: '#f8fafc', fontSize: '13px', boxSizing: 'border-box' }}
              />
            </div>

            {esCumpleanos() && incCumple && (
              <div style={{ backgroundColor: 'rgba(5, 150, 105, 0.2)', border: '1px solid #059669', padding: '8px', borderRadius: '6px', color: '#34d399', fontSize: '11px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Gift style={{ width: '16px', height: '16px' }} />
                <span><strong>¡Felicidades!</strong> Recibes un {incCumple.porcentaje || 10}% de descuento.</span>
              </div>
            )}

            <div>
              <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>Barbero Disponible ({nombreEstablecimientoActual})</label>
              <select
                value={barbero}
                onChange={(e) => setBarbero(e.target.value)}
                style={{ width: '100%', backgroundColor: '#020617', border: '1px solid #f59e0b', borderRadius: '6px', padding: '10px', color: '#f8fafc', fontSize: '13px', boxSizing: 'border-box', fontWeight: 'bold' }}
                required
              >
                {barberosFiltrados.length > 0 ? (
                  barberosFiltrados.map(b => (
                    <option key={b.id || b.nombre} value={supabaseConfigured ? b.id : b.nombre}>{b.nombre} ({b.especialidad})</option>
                  ))
                ) : (
                  <option value="">No hay barberos registrados en este establecimiento</option>
                )}
              </select>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>Servicio</label>
              <select
                value={servicio}
                onChange={(e) => setServicio(e.target.value)}
                style={{ width: '100%', backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '6px', padding: '10px', color: '#f8fafc', fontSize: '13px', boxSizing: 'border-box' }}
              >
                {serviciosFiltrados.map(s => (
                  <option key={s.id} value={s.nombre}>{s.nombre} (${s.precio.toLocaleString()})</option>
                ))}
              </select>
            </div>

            {modo === 'programada' && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '10px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>Fecha de Cita (Mes)</label>
                  <input
                    type="date"
                    value={fecha}
                    min={hoyStr}
                    onChange={(e) => setFecha(e.target.value)}
                    style={{ width: '100%', backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '6px', padding: '10px', color: '#f8fafc', fontSize: '13px', boxSizing: 'border-box' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '6px' }}>Seleccione Horario ({slotDuration === 30 ? 'Cada 30 min' : 'Cada hora'})</label>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px', maxHeight: '160px', overflowY: 'auto' }}>
                    {horasDisponibles.map(h => (
                      <button
                        key={h}
                        type="button"
                        onClick={() => setHora(h)}
                        style={{
                          backgroundColor: hora === h ? '#f59e0b' : '#020617',
                          color: hora === h ? '#020617' : '#cbd5e1',
                          border: hora === h ? '1px solid #fbbf24' : '1px solid #334155',
                          padding: '8px 4px',
                          borderRadius: '6px',
                          fontSize: '11px',
                          fontWeight: 'bold',
                          cursor: 'pointer'
                        }}
                      >
                        {h}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={guardandoReserva}
              style={{ backgroundColor: guardandoReserva ? '#64748b' : '#f59e0b', color: '#020617', fontWeight: 'bold', padding: '12px', borderRadius: '8px', fontSize: '13px', border: 'none', cursor: guardandoReserva ? 'wait' : 'pointer', marginTop: '6px' }}
            >
              {guardandoReserva ? 'Guardando y enviando avisos...' : modo === 'programada' ? 'Confirmar Cita Anticipada' : 'Registrar Ingreso Expreso QR'}
            </button>
            {errorReserva && <p role="alert" style={{ color: '#fda4af', fontSize: '11px', margin: 0 }}>{errorReserva}</p>}
          </form>
        </div>

        <div style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.3)', borderRadius: '12px', padding: '16px', display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', textAlign: 'center', boxSizing: 'border-box' }}>
          {modo === 'qr_walkin' && !citaCreada ? (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px' }}>
              <h4 style={{ color: '#fbbf24', margin: 0, fontSize: '14px' }}>Cartel QR Exclusivo: {nombreEstablecimientoActual}</h4>
              <p style={{ fontSize: '11px', color: '#94a3b8', margin: 0 }}>Escanee para registrarse de forma inmediata en este establecimiento.</p>
              <img
                src={`https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(`${window.location.origin}/?codigo=${codigoEstablecimientoActual}`)}`}
                alt="QR Recepción"
                style={{ border: '3px solid #fbbf24', borderRadius: '12px', padding: '6px', backgroundColor: '#ffffff', width: '150px', height: '150px', marginTop: '8px' }}
              />
            </div>
          ) : citaCreada ? (
            <div style={{ width: '100%', backgroundColor: '#020617', border: '1px solid #059669', borderRadius: '10px', padding: '12px', boxSizing: 'border-box' }}>
              <CheckCircle style={{ width: '28px', height: '28px', color: '#34d399', margin: '0 auto 6px auto' }} />
              <h4 style={{ color: '#34d399', margin: '0 0 6px 0', fontSize: '14px' }}>¡Cita Registrada Correctamente!</h4>
              <div style={{ fontSize: '11px', color: '#cbd5e1', textAlign: 'left', backgroundColor: '#0f172a', padding: '8px', borderRadius: '6px' }}>
                <p style={{ margin: '2px 0' }}><span style={{ color: '#94a3b8' }}>Establecimiento:</span> {nombreEstablecimientoActual}</p>
                <p style={{ margin: '2px 0' }}><span style={{ color: '#94a3b8' }}>Cliente:</span> {citaCreada.cliente}</p>
                <p style={{ margin: '2px 0' }}><span style={{ color: '#94a3b8' }}>Barbero:</span> {citaCreada.barbero}</p>
                <p style={{ margin: '2px 0' }}><span style={{ color: '#94a3b8' }}>Fecha/Hora:</span> {citaCreada.fecha} - {citaCreada.hora}</p>
                <p style={{ margin: '2px 0' }}><span style={{ color: '#94a3b8' }}>Valor:</span> ${citaCreada.precio.toLocaleString()}</p>
              </div>
            </div>
          ) : (
            <div style={{ color: '#64748b' }}>
              <span style={{ fontSize: '12px' }}>Complete el formulario para programar su espacio</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function VistaBarbero({ barberoActual, citas, onCrearCita, onActualizarCita, onEliminarCita, servicios, onCerrarSesion, devConfig, platformDeveloperConfig, onRedeemSubscription, renewalTarget, licenciaVencida, outOfHoursPaused = false, independentWarningUntil, currentTime = Date.now(), onSaveProfileFields, incentivos, activeRole, tenantPrincipal, tenants, isDeveloperView, uiMode = 'full', onAppointmentReceived }) {
  const [servicioRapido, setServicioRapido] = useState(servicios[0]?.nombre || '');
  const [precioRapido, setPrecioRapido] = useState(servicios[0]?.precio || 25000);
  const [metodoPagoSeleccionado, setMetodoPagoSeleccionado] = useState('efectivo');
  const [quickChargeExpanded, setQuickChargeExpanded] = useState(false);
  const [nuevaClaveBarbero, setNuevaClaveBarbero] = useState('');
  const [confirmarClaveBarbero, setConfirmarClaveBarbero] = useState('');
  const barberProfileStorageId = barberoActual?.authUserId || barberoActual?.id;
  const [selfManagementTimer, setSelfManagementTimer] = useState(() => (
    barberoActual?.barberSelfManagement || readSelfManagementTimer(barberProfileStorageId)
  ));
  const [selfManagementData, setSelfManagementData] = useState(() => (
    readProfileOverrides()[barberProfileStorageId]?.barber_self_management_data || {
      introSeen: false,
      paysChair: null,
      chairFrequency: 'weekly',
      chairAmount: ''
    }
  ));
  const [barberSupplies, setBarberSupplies] = useState(() => (
    Array.isArray(barberoActual?.barberSupplies) ? barberoActual.barberSupplies : []
  ));
  const [newSupplyName, setNewSupplyName] = useState('');
  const [newSupplyPrice, setNewSupplyPrice] = useState('');
  const [profileSaveError, setProfileSaveError] = useState('');
  const [warningReminder, setWarningReminder] = useState(null);

  const [citaACancelar, setCitaACancelar] = useState(null);
  const [motivoPreset, setMotivoPreset] = useState('Cliente no asistió a la cita');
  const [motivoLibre, setMotivoLibre] = useState('');

  const sedeBarbero = tenants.find(t => t.id === barberoActual?.sedeId) || tenantPrincipal;
  const barberModules = getAccountSaasModules(sedeBarbero);
  const barberQuickTurnEnabled = sedeBarbero?.quick_turn_enabled === true
    && getSaasModuleState(barberModules, 'quickTurn') === 'active'
    && getSaasModuleState(barberModules, 'barberQuickTurns') === 'active';
  const canChangeBarberPassword = !barberoAccesoAnulado(barberoActual)
    && !isDeveloperView;
  const barberAccountBlocked = barberoBloqueado(barberoActual);
  const urlWhatsapp = `https://wa.me/${devConfig?.whatsappSoporte || '573001234567'}?text=${encodeURIComponent(devConfig?.mensajeRenovacion || 'Hola')}`;
  const urlIndependentRequest = `https://wa.me/${devConfig?.whatsappSoporte || '573001234567'}?text=${encodeURIComponent(`Hola, soy ${barberoActual?.nombre || 'barbero'} y deseo solicitar mi paso a Barbero Independiente.`)}`;

  useEffect(() => {
    setSelfManagementTimer(barberoActual?.barberSelfManagement || readSelfManagementTimer(barberProfileStorageId));
    const stored = readProfileOverrides()[barberProfileStorageId]?.barber_self_management_data;
    setSelfManagementData(stored || { introSeen: false, paysChair: null, chairFrequency: 'weekly', chairAmount: '' });
    setBarberSupplies(Array.isArray(barberoActual?.barberSupplies) ? barberoActual.barberSupplies : []);
  }, [barberoActual?.id, barberoActual?.barberSelfManagement, barberoActual?.barberSupplies, barberProfileStorageId]);

  useEffect(() => {
    const until = independentWarningUntil ? new Date(independentWarningUntil).getTime() : NaN;
    if (!Number.isFinite(until) || until <= currentTime || !barberProfileStorageId) return undefined;
    const expiryDay = fechaLocalIso(new Date(until));
    if (fechaLocalIso(new Date(currentTime)) !== expiryDay) return undefined;
    const reminders = [
      { hour: 9, label: 'mañana' },
      { hour: 14, label: 'tarde' },
      { hour: 19, label: 'noche' }
    ];
    const due = reminders.filter(reminder => {
      const reminderAt = new Date(`${expiryDay}T${String(reminder.hour).padStart(2, '0')}:00:00`).getTime();
      const key = `gol_cut_warning_reminder:${barberProfileStorageId}:${until}:${reminder.hour}`;
      if (currentTime < reminderAt || currentTime > until || localStorage.getItem(key)) return false;
      localStorage.setItem(key, '1');
      return true;
    });
    if (due.length) {
      setWarningReminder({
        label: due[due.length - 1].label,
        remainingMs: Math.max(0, until - currentTime)
      });
    }
    return undefined;
  }, [independentWarningUntil, currentTime, barberProfileStorageId]);

  const saveSelfManagementData = (patch) => {
    const updated = { ...selfManagementData, ...patch };
    try {
      saveProfileOverride(barberProfileStorageId, { barber_self_management_data: updated });
      setSelfManagementData(updated);
      setProfileSaveError('');
    } catch (error) {
      setProfileSaveError(`No se pudo guardar la configuración local de autogestión: ${error.message}`);
    }
  };

  const saveBarberSupplies = async (supplies) => {
    setBarberSupplies(supplies);
    if (!onSaveProfileFields) {
      setProfileSaveError('No está disponible la persistencia del perfil.');
      return;
    }
    const result = await onSaveProfileFields(barberoActual, { barber_supplies: supplies });
    setProfileSaveError(result.warning || '');
  };

  const handleChangeBarberPassword = async (event) => {
    event.preventDefault();
    if (nuevaClaveBarbero.length < 8 || nuevaClaveBarbero !== confirmarClaveBarbero) {
      alert(nuevaClaveBarbero.length < 8
        ? 'La nueva contraseña debe tener al menos 8 caracteres.'
        : 'Las contraseñas no coinciden.');
      return;
    }
    if (!canChangeBarberPassword || barberAccountBlocked) return;
    try {
      const { error } = await supabase.auth.updateUser({ password: nuevaClaveBarbero });
      if (error) throw error;
    } catch (error) {
      alert(error.message || 'No se pudo cambiar la contraseña.');
      return;
    }
    try {
      await requestStaffApi('/api/staff/credentials', {
        method: 'PATCH',
        body: JSON.stringify({ action: 'password-updated' })
      });
      setNuevaClaveBarbero('');
      setConfirmarClaveBarbero('');
      alert('La contraseña se actualizó correctamente.');
    } catch (error) {
      alert(`La contraseña cambió, pero no se pudo registrar la fecha del cambio: ${error.message}`);
    }
  };

  if (licenciaVencida) {
    return (
      <div style={{ backgroundColor: '#0f172a', border: '1px solid #f43f5e', borderRadius: '16px', padding: '24px', textAlign: 'center', maxWidth: '500px', margin: '40px auto' }}>
        <AlertTriangle style={{ width: '48px', height: '48px', color: '#f43f5e', margin: '0 auto 12px auto' }} />
        <h3 style={{ color: '#f43f5e', margin: '0 0 8px 0', fontSize: '18px' }}>Suscripción de Barbería Pausada</h3>
        <p style={{ color: '#cbd5e1', fontSize: '12px', margin: '0 0 16px 0' }}>La membresía mensual ha caducado. Contacte al desarrollador.</p>
        {activeRole !== 'evaluador' && activeRole !== 'sucursal_demo' && (
          <a href={urlWhatsapp} target="_blank" rel="noopener noreferrer" style={{ backgroundColor: '#059669', color: '#fff', textDecoration: 'none', padding: '10px 16px', borderRadius: '8px', fontSize: '12px', fontWeight: 'bold', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <MessageCircle style={{ width: '16px', height: '16px' }} /> Contactar al Desarrollador
          </a>
        )}
        {renewalTarget && (
          <SubscriptionRenewalPanel
            targetId={renewalTarget.targetId}
            targetKind={renewalTarget.targetKind}
            developerConfig={platformDeveloperConfig}
            onRedeem={onRedeemSubscription}
            subscriptionExpiresAt={barberoActual?.subscription_expires_at}
            currentTime={currentTime}
            visible={activeRole === 'admin' || activeRole === 'barbero_independiente'}
          />
        )}
      </div>
    );
  }

  if (outOfHoursPaused) {
    const transitionMessage = `Hola, soy ${barberoActual?.nombre || 'barbero'} y deseo solicitar mi transición a Barbero Independiente conservando mi correo actual de Supabase Auth.`;
    const independentRequestUrl = `https://wa.me/${devConfig?.whatsappSoporte || '573001234567'}?text=${encodeURIComponent(transitionMessage)}`;
    return (
      <section role="status" style={{ backgroundColor: '#0f172a', border: '1px solid #f59e0b', borderRadius: '14px', padding: '24px', textAlign: 'center', maxWidth: '560px', margin: '36px auto' }}>
        <Clock style={{ width: '42px', height: '42px', color: '#fbbf24', margin: '0 auto 12px' }} />
        <h2 style={{ color: '#fbbf24', margin: '0 0 8px', fontSize: '18px' }}>Pausa por actividad fuera del horario habitual</h2>
        <p style={{ color: '#cbd5e1', fontSize: '12px', lineHeight: 1.6 }}>
          El administrador pausó el acceso vinculado por uso fuera del horario de su barbería. Esta pausa es independiente del pago o bloqueo de silla.
          Puedes solicitar el cambio a Barbero Independiente para operar con tu propio perfil y conservar el espacio de autogestión.
        </p>
        <a href={independentRequestUrl} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', backgroundColor: '#059669', color: '#fff', textDecoration: 'none', padding: '10px 14px', borderRadius: '7px', fontWeight: 'bold', fontSize: '12px' }}>
          <MessageCircle style={{ width: '15px', height: '15px' }} /> Solicitar transición a Barbero Independiente
        </a>
        <button type="button" onClick={onCerrarSesion} style={{ display: 'block', margin: '12px auto 0', backgroundColor: '#334155', color: '#fff', border: 0, borderRadius: '6px', padding: '8px 12px', cursor: 'pointer' }}>Salir</button>
      </section>
    );
  }

  const nombreBarberoActualLimpio = (barberoActual?.nombre || '').trim().toLowerCase();
  const incBarbero = incentivos.find(i => (i.tipo === 'barbero' || i.tipo === 'bono_barbero') && i.activo && (i.destinatario === 'Todos los Barberos' || i.destinatario?.toLowerCase() === nombreBarberoActualLimpio));
  
  const citasBarbero = citas.filter(c => {
    const appointmentEntityId = c.bookingEntityId || c.booking_entity_id;
    if (appointmentEntityId) return appointmentEntityId === barberoActual?.id;
    return !supabaseConfigured && (c.barbero || '').trim().toLowerCase() === nombreBarberoActualLimpio;
  });

  const atencionesBarbero = citasBarbero.filter(c => c.estado === 'completada').length;
   
  const transferenciasNoRegistradas = citasBarbero.filter(c => c.estado === 'completada' && c.metodoPago === 'transferencia' && !c.registradoEnApp).length;
  const meta = incBarbero?.metaCitas || 15;
  const porcentajeAvance = Math.max(0, Math.min(Math.round(((atencionesBarbero - (transferenciasNoRegistradas * 2)) / meta) * 100), 100));

  const handleEstadoCita = async (id, nuevoEstado) => {
    try {
      await onActualizarCita(id, { estado: nuevoEstado, registradoEnApp: true });
    } catch (error) {
      alert(error.message || 'No se pudo actualizar la cita.');
    }
  };

  const handleEliminarCitaBarbero = (id) => {
    if (window.confirm('¿Desea anular o eliminar definitivamente esta cita de la lista?')) {
      onEliminarCita(id).catch(error => alert(error.message || 'No se pudo eliminar la cita.'));
    }
  };

  const handleConfirmarCancelacion = (e) => {
    e.preventDefault();
    if (!citaACancelar) return;
    const justificacionFinal = motivoPreset === 'Otro motivo...' ? motivoLibre.trim() : motivoPreset;

    onActualizarCita(citaACancelar.id, {
      estado: 'cancelada',
      motivoCancelacion: justificacionFinal
    }).catch(error => alert(error.message || 'No se pudo cancelar la cita.'));

    setCitaACancelar(null);
    setMotivoLibre('');
  };

  const handleCambioServicio = (nombreServ) => {
    setServicioRapido(nombreServ);
    const sObj = servicios.find(s => s.nombre === nombreServ);
    if (sObj) setPrecioRapido(sObj.precio);
  };

  const handleCorteDirecto = (e) => {
    e.preventDefault();
    if (!barberQuickTurnEnabled) return;
    const valorFinal = Number(precioRapido);

    const nueva = {
      id: 'c' + Date.now(),
      cliente: metodoPagoSeleccionado === 'transferencia' ? 'Cliente (Pago por Transferencia)' : 'Cliente Presencial (Efectivo)',
      tipoCobro: 'sin_cita',
      barbero: barberoActual?.nombre || 'Barbero',
      servicio: servicioRapido,
      fecha: fechaLocalIso(),
      hora: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      precio: valorFinal,
      estado: 'completada',
      metodoPago: metodoPagoSeleccionado,
      registradoEnApp: true,
      motivoCancelacion: null
    };

    onCrearCita(nueva, barberoActual?.id)
      .catch(error => alert(error.message || 'No se pudo guardar el servicio.'));
  };

  const handleSaveSupply = (event) => {
    event.preventDefault();
    const name = newSupplyName.trim();
    const price = Number(newSupplyPrice);
    if (!name || !Number.isFinite(price) || price < 0) {
      setProfileSaveError('Ingresa el nombre completo del insumo y un precio válido.');
      return;
    }
    saveBarberSupplies([...barberSupplies, {
      id: `supply-${Date.now()}`,
      name,
      price,
      purchasedAt: fechaLocalIso(new Date(currentTime))
    }]);
    setNewSupplyName('');
    setNewSupplyPrice('');
  };

  const removeSupply = (supplyId) => {
    saveBarberSupplies(barberSupplies.filter(supply => supply.id !== supplyId));
  };

  const hoy = fechaLocalIso(new Date(currentTime));
  const mesActual = hoy.slice(0, 7);
  const ingresosHoy = sumPaidAppointments(citasBarbero, date => date === hoy);
  const ingresosMes = sumPaidAppointments(citasBarbero, date => date.startsWith(mesActual));
  const daysInMonth = new Date(Number(mesActual.slice(0, 4)), Number(mesActual.slice(5, 7)), 0).getDate();
  const frequencyDays = { weekly: 7, biweekly: 14, monthly: daysInMonth };
  const chairDailyCost = selfManagementData.paysChair === 'yes'
    ? (Number(selfManagementData.chairAmount) || 0) / (frequencyDays[selfManagementData.chairFrequency] || 7)
    : 0;
  const suppliesSpentToday = barberSupplies
    .filter(supply => supply.purchasedAt === hoy)
    .reduce((total, supply) => total + (Number(supply.price) || 0), 0);
  const dailyCleanIncome = ingresosHoy - chairDailyCost - suppliesSpentToday;
  const independentWarningRemaining = independentWarningUntil
    ? new Date(independentWarningUntil).getTime() - currentTime
    : null;
  const selfManagementRemaining = selfManagementTimer.paused
    ? Number(selfManagementTimer.remainingMs) || 0
    : selfManagementTimer.expiresAt
      ? new Date(selfManagementTimer.expiresAt).getTime() - currentTime
      : SELF_MANAGEMENT_TRIAL_MS;
  const selfManagementExpired = selfManagementTimer.enabled
    && !selfManagementTimer.paused
    && selfManagementRemaining <= 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', width: '100%', boxSizing: 'border-box' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(245, 158, 11, 0.2)', paddingBottom: '12px', gap: '8px' }}>
        <div>
          <h2 style={{ fontSize: '20px', fontWeight: 'bold', color: '#fbbf24', margin: 0 }}>Panel Barbero - {barberoActual?.nombre}</h2>
          <p style={{ color: '#94a3b8', fontSize: '11px', margin: '2px 0 0 0' }}>Sede: {sedeBarbero.nombreBarberia} | Suscripción del barbero: <strong style={{ color: '#38bdf8' }}>{etiquetaSuscripcion(barberoActual)}</strong></p>
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <div aria-label="Ingresos propios del día y mes" style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.3)', padding: '6px 10px', borderRadius: '6px', fontSize: '11px' }}>
            Hoy <strong style={{ color: '#34d399' }}>${ingresosHoy.toLocaleString()}</strong> · Mes <strong style={{ color: '#34d399' }}>${ingresosMes.toLocaleString()}</strong>
          </div>
          <button type="button" onClick={onCerrarSesion} style={{ padding: '6px 10px', backgroundColor: '#334155', color: '#f8fafc', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '11px' }}>Salir</button>
        </div>
      </div>

      {!isDeveloperView && renewalTarget && (
        <SubscriptionRenewalPanel
          targetId={renewalTarget.targetId}
          targetKind={renewalTarget.targetKind}
          developerConfig={platformDeveloperConfig}
          onRedeem={onRedeemSubscription}
          subscriptionExpiresAt={barberoActual?.subscription_expires_at}
          currentTime={currentTime}
          visible={activeRole === 'admin' || activeRole === 'barbero_independiente'}
        />
      )}
      {independentWarningRemaining !== null && independentWarningRemaining > 0 && (
        <section role="status" style={{ backgroundColor: '#451a03', border: '1px solid #f59e0b', borderRadius: '9px', padding: '10px 12px', color: '#fde68a', fontSize: '11px' }}>
          Aviso de transición independiente: quedan <strong>{formatRemainingTime(independentWarningRemaining)}</strong> para regularizarlo.
          <a href={urlIndependentRequest} target="_blank" rel="noopener noreferrer" style={{ color: '#6ee7b7', marginLeft: '8px', fontWeight: 'bold' }}>Solicitar paso a Independiente</a>
        </section>
      )}
      {warningReminder && (
        <section role="status" style={{ backgroundColor: '#7c2d12', border: '1px solid #fb923c', borderRadius: '9px', padding: '10px 12px', color: '#ffedd5', fontSize: '11px' }}>
          Recordatorio de {warningReminder.label}: quedan {formatRemainingTime(warningReminder.remainingMs)} para regularizar el aviso.
          <a href={urlIndependentRequest} target="_blank" rel="noopener noreferrer" style={{ color: '#bbf7d0', marginLeft: '8px', fontWeight: 'bold' }}>Solicitar Independiente</a>
        </section>
      )}

      {selfManagementTimer.enabled && !selfManagementTimer.hidden && !selfManagementTimer.blocked && (
        selfManagementExpired ? (
          <section role="status" style={{ backgroundColor: '#0f172a', border: '1px solid #f59e0b', borderRadius: '10px', padding: '14px' }}>
            <h3 style={{ margin: '0 0 6px', color: '#fbbf24', fontSize: '13px' }}>Terminó el periodo de autogestión</h3>
            <p style={{ margin: '0 0 8px', color: '#cbd5e1', fontSize: '11px' }}>La prueba de autogestión de silla/insumos terminó. Tu acceso operativo y cualquier cobro de silla siguen siendo independientes.</p>
            <a href={urlIndependentRequest} target="_blank" rel="noopener noreferrer" style={{ color: '#6ee7b7', fontSize: '11px', fontWeight: 'bold' }}>Solicitar paso a Barbero Independiente</a>
          </section>
        ) : !selfManagementData.introSeen ? (
          <section style={{ backgroundColor: '#0f172a', border: '1px solid #3b82f6', borderRadius: '10px', padding: '14px' }}>
            <h3 style={{ margin: '0 0 6px', color: '#93c5fd', fontSize: '13px' }}>Tu espacio de autogestión</h3>
            <p style={{ margin: '0 0 10px', color: '#cbd5e1', fontSize: '11px' }}>Este espacio sirve para llevar el control de lo que gastas y de lo que te queda limpio al día. Tus compras quedan en tu perfil individual, separadas de la caja de la barbería; no modifica el bloqueo operativo ni el cobro de silla.</p>
            <button type="button" onClick={() => saveSelfManagementData({ introSeen: true })} style={{ backgroundColor: '#2563eb', color: '#fff', border: 0, borderRadius: '5px', padding: '7px 10px', fontWeight: 'bold', cursor: 'pointer' }}>Entendido, continuar</button>
          </section>
        ) : (
          <section style={{ backgroundColor: '#0f172a', border: '1px solid #3b82f6', borderRadius: '10px', padding: '14px', display: 'grid', gap: '10px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
              <h3 style={{ margin: 0, color: '#93c5fd', fontSize: '13px' }}>Autogestión de silla e insumos</h3>
              <span style={{ color: selfManagementTimer.paused ? '#fbbf24' : '#94a3b8', fontSize: '10px' }}>
                {selfManagementTimer.paused ? 'Temporizador pausado' : `Prueba: ${formatRemainingTime(selfManagementRemaining)}`}
              </span>
            </div>
            <p style={{ margin: 0, color: '#94a3b8', fontSize: '10px' }}>Tus compras se guardan en tu perfil individual y no afectan la caja de la barbería.</p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px' }}>
              <label style={{ color: '#cbd5e1', fontSize: '11px' }}>¿Pagas silla o puesto?
                <select value={selfManagementData.paysChair || ''} onChange={event => saveSelfManagementData({ paysChair: event.target.value })} style={{ display: 'block', width: '100%', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px' }}>
                  <option value="">Selecciona</option><option value="yes">Sí</option><option value="no">No</option>
                </select>
              </label>
              {selfManagementData.paysChair === 'yes' && <>
                <label style={{ color: '#cbd5e1', fontSize: '11px' }}>Frecuencia
                  <select value={selfManagementData.chairFrequency} onChange={event => saveSelfManagementData({ chairFrequency: event.target.value })} style={{ display: 'block', width: '100%', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px' }}>
                    <option value="weekly">Semanal</option><option value="biweekly">Quincenal</option><option value="monthly">Mensual</option>
                  </select>
                </label>
                <label style={{ color: '#cbd5e1', fontSize: '11px' }}>Monto pagado
                  <input type="number" min="0" value={selfManagementData.chairAmount} onChange={event => saveSelfManagementData({ chairAmount: event.target.value })} style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px' }} />
                </label>
              </>}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px', alignItems: 'end' }}>
              <input aria-label="Nombre completo del producto o insumo" value={newSupplyName} onChange={event => setNewSupplyName(event.target.value)} placeholder="Nombre completo del producto/insumo" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '11px' }} />
              <input aria-label="Precio del producto o insumo" type="number" min="0" value={newSupplyPrice} onChange={event => setNewSupplyPrice(event.target.value)} placeholder="Precio" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '11px' }} />
              <button type="button" onClick={handleSaveSupply} style={{ backgroundColor: '#2563eb', color: '#fff', border: 0, borderRadius: '5px', padding: '7px 10px', fontWeight: 'bold', cursor: 'pointer' }}>Guardar insumo</button>
            </div>
            {barberSupplies.map(supply => (
              <div key={supply.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', color: '#cbd5e1', fontSize: '11px', borderTop: '1px solid #1e293b', paddingTop: '6px' }}>
                <span>{supply.name} · ${(Number(supply.price) || 0).toLocaleString('es-CO')}</span>
                <button type="button" onClick={() => removeSupply(supply.id)} style={{ backgroundColor: '#7f1d1d', color: '#fecaca', border: 0, borderRadius: '4px', padding: '4px 7px', cursor: 'pointer' }}>Eliminar</button>
              </div>
            ))}
            <p style={{ margin: 0, color: '#cbd5e1', fontSize: '11px' }}>
              Producido hoy ${ingresosHoy.toLocaleString('es-CO')} − silla diaria ${chairDailyCost.toLocaleString('es-CO')} − insumos comprados hoy ${suppliesSpentToday.toLocaleString('es-CO')} = <strong style={{ color: dailyCleanIncome >= 0 ? '#34d399' : '#fca5a5' }}>limpio ${dailyCleanIncome.toLocaleString('es-CO')}</strong>.
              {dailyCleanIncome > 0 ? ' Vas construyendo un mejor control de tu esfuerzo diario.' : ' Registra tus movimientos para identificar oportunidades de mejorar tu ganancia.'}
            </p>
            {profileSaveError && <p role="alert" style={{ margin: 0, color: '#fca5a5', fontSize: '10px' }}>{profileSaveError}</p>}
          </section>
        )
      )}
      {selfManagementTimer.enabled && (selfManagementTimer.hidden || selfManagementTimer.blocked) && (
        <p role="status" style={{ margin: 0, color: '#94a3b8', fontSize: '10px' }}>El espacio de autogestión no está disponible. Esto no afecta tu acceso operativo ni la silla.</p>
      )}
      {supabaseConfigured && !isDeveloperView && (
        <RealtimeAppointmentAlerts
          entityId={barberoActual?.id}
          onAppointmentReceived={onAppointmentReceived}
        />
      )}

      {supabaseConfigured && (
        <section style={{ backgroundColor: '#0f172a', border: '1px solid #334155', borderRadius: '10px', padding: '12px' }}>
          <h3 style={{ margin: '0 0 8px', color: '#fbbf24', fontSize: '12px' }}>Datos de acceso</h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px' }}>
            <input aria-label="Usuario de acceso" value={barberoActual?.username || ''} readOnly placeholder="Usuario" style={{ backgroundColor: '#020617', color: '#cbd5e1', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '11px' }} />
            <input aria-label="Correo de acceso" type="email" value={barberoActual?.email || ''} readOnly placeholder="Correo" style={{ backgroundColor: '#020617', color: '#cbd5e1', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '11px' }} />
          </div>
          {canChangeBarberPassword && (
            <form onSubmit={handleChangeBarberPassword} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px', marginTop: '8px' }}>
              <input aria-label="Nueva contraseña de barbero" type="password" autoComplete="new-password" value={nuevaClaveBarbero} onChange={event => setNuevaClaveBarbero(event.target.value)} minLength={8} required placeholder="Nueva contraseña (mínimo 8 caracteres)" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '11px' }} />
              <input aria-label="Confirmar contraseña de barbero" type="password" autoComplete="new-password" value={confirmarClaveBarbero} onChange={event => setConfirmarClaveBarbero(event.target.value)} minLength={8} required placeholder="Confirmar nueva contraseña" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '11px' }} />
              <button type="submit" disabled={barberAccountBlocked} style={{ backgroundColor: barberAccountBlocked ? '#475569' : '#3b82f6', color: '#fff', border: 'none', borderRadius: '5px', padding: '7px', fontSize: '11px', fontWeight: 'bold' }}>Cambiar contraseña</button>
            </form>
          )}
        </section>
      )}

      {incBarbero && (
        <div style={{ backgroundColor: '#0f172a', border: '1px solid #3b82f6', borderRadius: '10px', padding: '12px', boxSizing: 'border-box' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
            <span style={{ fontSize: '11px', color: '#93c5fd', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '4px' }}>
              <Award style={{ width: '14px', height: '14px' }} /> {incBarbero.titulo}:
            </span>
            <span style={{ fontSize: '11px', color: '#60a5fa', fontWeight: 'bold' }}>{atencionesBarbero} Atenciones ({porcentajeAvance}%)</span>
          </div>
          <p style={{ fontSize: '10px', color: '#94a3b8', margin: '0 0 6px 0' }}>{incBarbero.descripcion} (Destinado a: {incBarbero.destinatario})</p>
          <div style={{ width: '100%', height: '8px', backgroundColor: '#020617', borderRadius: '4px', overflow: 'hidden' }}>
            <div style={{ width: `${porcentajeAvance}%`, height: '100%', backgroundColor: '#3b82f6', transition: 'width 0.3s ease' }}></div>
          </div>
        </div>
      )}

      {barberQuickTurnEnabled && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '8px' }}>
          <button type="button" aria-expanded={quickChargeExpanded} onClick={() => setQuickChargeExpanded(expanded => !expanded)} style={{ padding: '10px 14px', fontSize: '0.88rem', fontWeight: '600', border: '1px solid rgba(212, 175, 55, 0.55)', background: '#1a1a1a', color: '#f3f4f6', borderRadius: '8px', cursor: 'pointer' }}>
            {quickChargeExpanded ? 'Cerrar turno rápido' : '＋ Turno rápido / sin celular'}
          </button>
          {quickChargeExpanded && (
            <div style={{ width: '100%', backgroundColor: '#0f172a', border: '1px solid #334155', borderRadius: '8px', padding: '10px', boxSizing: 'border-box' }}>
              <form onSubmit={handleCorteDirecto} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '8px' }}>
                  <select value={servicioRapido} onChange={(e) => handleCambioServicio(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }}>
                    {servicios.map(s => <option key={s.id} value={s.nombre}>{s.nombre}</option>)}
                  </select>
                  <input type="number" value={precioRapido} onChange={(e) => setPrecioRapido(e.target.value)} placeholder="Valor ($)" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} required />
                  <select value={metodoPagoSeleccionado} onChange={(e) => setMetodoPagoSeleccionado(e.target.value)} style={{ backgroundColor: '#020617', color: '#34d399', border: '1px solid #34d399', padding: '8px', borderRadius: '6px', fontSize: '11px', fontWeight: 'bold' }}>
                    <option value="efectivo">💵 Pago en Efectivo</option>
                    <option value="transferencia">📱 📲 Pago por Transferencia</option>
                  </select>
                  <button type="submit" style={{ backgroundColor: '#059669', color: '#fff', border: 'none', padding: '8px', borderRadius: '6px', fontWeight: 'bold', cursor: 'pointer', fontSize: '11px' }}>Registrar Cobro</button>
                </div>
              </form>
            </div>
          )}
          {!barberQuickTurnEnabled && getSaasModuleState(barberModules, 'quickTurn') === 'locked'
            && <SaasModuleAccess modules={barberModules} moduleKey="quickTurn" label="Turno rápido / cobro sin cita" />}
          {!barberQuickTurnEnabled && getSaasModuleState(barberModules, 'barberQuickTurns') === 'locked'
            && <SaasModuleAccess modules={barberModules} moduleKey="barberQuickTurns" label="Motiladas como barbero" />}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '12px', width: '100%' }}>
        {citasBarbero.length > 0 ? (
          citasBarbero.map(c => (
            <div key={c.id} style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.3)', borderRadius: '10px', padding: '12px', boxSizing: 'border-box' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div>
                  <h4 style={{ margin: 0, color: '#f8fafc', fontSize: '13px' }}>{c.cliente}</h4>
                  <p style={{ margin: '2px 0', color: '#fbbf24', fontSize: '11px' }}>{c.servicio}</p>
                </div>
                <span style={{ fontSize: '10px', padding: '2px 6px', borderRadius: '4px', backgroundColor: c.estado === 'completada' ? 'rgba(52, 211, 153, 0.2)' : 'rgba(245, 158, 11, 0.2)', color: c.estado === 'completada' ? '#34d399' : '#fbbf24', fontWeight: 'bold' }}>
                  {c.estado} ({c.metodoPago || 'efectivo'})
                </span>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: '#94a3b8', borderTop: '1px solid #1e293b', paddingTop: '6px', marginTop: '6px' }}>
                <span>{c.fecha} - {c.hora}</span>
                <span style={{ color: '#34d399', fontWeight: 'bold' }}>${(c.precio || 0).toLocaleString()}</span>
              </div>
              {uiMode !== 'basic' && (() => {
                const history = summarizeRecentClientHistory(citasBarbero, c.cliente);
                return history && <p style={{ margin: '6px 0 0', color: '#94a3b8', fontSize: '9px' }}>Últimas citas del cliente: {history.completed} completadas · {history.cancelled} anuladas.</p>;
              })()}

              <div style={{ display: 'flex', gap: '6px', marginTop: '8px' }}>
                {c.estado !== 'completada' && c.estado !== 'cancelada' && (
                  <button 
                    type="button"
                    onClick={() => handleEstadoCita(c.id, 'completada')} 
                    style={{ flex: 1, padding: '6px', backgroundColor: '#064e3b', color: '#34d399', border: '1px solid #059669', borderRadius: '4px', fontWeight: 'bold', cursor: 'pointer', fontSize: '10px' }}
                  >
                    Atendido
                  </button>
                )}
                {c.estado !== 'cancelada' && c.estado !== 'completada' && (
                  <button 
                    type="button"
                    onClick={() => setCitaACancelar(c)} 
                    style={{ padding: '6px 8px', backgroundColor: '#450a0a', color: '#f87171', border: '1px solid #ef4444', borderRadius: '4px', fontWeight: 'bold', cursor: 'pointer', fontSize: '10px' }}
                  >
                    Anular / No Asistió
                  </button>
                )}
                <button 
                  type="button"
                  onClick={() => handleEliminarCitaBarbero(c.id)} 
                  style={{ backgroundColor: '#334155', color: '#f87171', border: '1px solid #64748b', padding: '6px 8px', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}
                >
                  Eliminar
                </button>
              </div>
            </div>
          ))
        ) : (
          <div style={{ gridColumn: '1 / -1', padding: '24px', backgroundColor: '#0f172a', borderRadius: '10px', textAlign: 'center', color: '#94a3b8', fontSize: '12px' }}>
            No hay citas asignadas.
          </div>
        )}
      </div>

      {citaACancelar && (
        <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(2, 6, 23, 0.85)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50, padding: '16px' }}>
          <div style={{ backgroundColor: '#0f172a', border: '1px solid #f43f5e', borderRadius: '16px', maxWidth: '400px', width: '100%', padding: '20px' }}>
            <h3 style={{ margin: '0 0 10px 0', color: '#f43f5e', fontSize: '16px' }}>Anular Cita / Justificar Ausencia</h3>
            <form onSubmit={handleConfirmarCancelacion} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <select value={motivoPreset} onChange={(e) => setMotivoPreset(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '12px' }}>
                <option value="Cliente no asistió">Cliente no asistió a la cita</option>
                <option value="Barbero ausente / calamidad">Barbero ausente / calamidad</option>
                <option value="Otro motivo...">Otro motivo...</option>
              </select>
              {motivoPreset === 'Otro motivo...' && (
                <textarea rows={3} value={motivoLibre} onChange={(e) => setMotivoLibre(e.target.value)} placeholder="Describa el motivo..." style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '12px' }} required />
              )}
              <div style={{ display: 'flex', gap: '8px' }}>
                <button type="button" onClick={() => setCitaACancelar(null)} style={{ flex: 1, backgroundColor: '#334155', color: '#fff', padding: '8px', borderRadius: '6px', border: 'none', cursor: 'pointer' }}>Volver</button>
                <button type="submit" style={{ flex: 1, backgroundColor: '#450a0a', color: '#f87171', border: '1px solid #ef4444', padding: '8px', borderRadius: '6px', fontWeight: 'bold', cursor: 'pointer' }}>Confirmar Anulación</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function VistaBarberoIndependiente({ perfilIndependiente, setPerfilesIndependientes, perfilesIndependientes, tenants = [], citas, onCrearCita, onActualizarCita, onEliminarCita, onCerrarSesion, devConfig, platformDeveloperConfig, onRedeemSubscription, currentTime = Date.now(), activeRole, isDeveloperView, showPlanInfo = false, onSaveProfileFields, onSaveLogo, onSaveSupplies, onAppointmentReceived }) {
  const [servicioNombre, setServicioNombre] = useState('');
  const [servicioPrecio, setServicioPrecio] = useState('');
  const [servicioDuracion, setServicioDuracion] = useState('30 min');
  const [nuevaClaveIndependiente, setNuevaClaveIndependiente] = useState('');
  const [confirmarClaveIndependiente, setConfirmarClaveIndependiente] = useState('');

  const [servicioSeleccionado, setServicioSeleccionado] = useState(perfilIndependiente.serviciosPropios[0]?.nombre || '');
  const [precioCobro, setPrecioCobro] = useState(perfilIndependiente.serviciosPropios[0]?.precio || 30000);
  const [metodoPago, setMetodoPago] = useState('efectivo');

  const [citaACancelarIndep, setCitaACancelarIndep] = useState(null);
  const [motivoPresetIndep, setMotivoPresetIndep] = useState('Cliente no asistió a la cita');
  const [motivoLibreIndep, setMotivoLibreIndep] = useState('');
  const [chairRentType, setChairRentType] = useState(perfilIndependiente.chairRentType || 'monthly');
  const [chairRentValue, setChairRentValue] = useState(perfilIndependiente.chairRentValue || 0);
  const [personalGoals, setPersonalGoals] = useState(Array.isArray(perfilIndependiente.personalGoals) ? perfilIndependiente.personalGoals : []);
  const [newGoalName, setNewGoalName] = useState('');
  const [newGoalTarget, setNewGoalTarget] = useState('');
  const [newGoalSaved, setNewGoalSaved] = useState('');
  const [independentSupplies, setIndependentSupplies] = useState(
    Array.isArray(perfilIndependiente.independentSupplies) ? perfilIndependiente.independentSupplies : []
  );
  const [newIndependentSupplyName, setNewIndependentSupplyName] = useState('');
  const [newIndependentSupplyPrice, setNewIndependentSupplyPrice] = useState('');
  const [clientNotes, setClientNotes] = useState([]);
  const [newClientName, setNewClientName] = useState('');
  const [newClientPhone, setNewClientPhone] = useState('');
  const [newClientNote, setNewClientNote] = useState('');
  const [independentProfileError, setIndependentProfileError] = useState('');
  const [shareLinkCopied, setShareLinkCopied] = useState(false);
  const [quickChargeExpanded, setQuickChargeExpanded] = useState(false);

  const independentProfileStorageId = perfilIndependiente.authUserId || perfilIndependiente.id;
  const independentSelfManagement = perfilIndependiente.barberSelfManagement
    || readSelfManagementTimer(independentProfileStorageId);
  const independentSelfManagementRemaining = independentSelfManagement.paused
    ? Number(independentSelfManagement.remainingMs) || 0
    : independentSelfManagement.expiresAt
      ? new Date(independentSelfManagement.expiresAt).getTime() - (Number(currentTime) || Date.now())
      : SELF_MANAGEMENT_TRIAL_MS;
  const independentSelfManagementVisible = independentSelfManagement.enabled === true
    && !independentSelfManagement.hidden
    && !independentSelfManagement.blocked
    && (independentSelfManagement.paused || independentSelfManagementRemaining > 0);
  const tenantActivo = tenants.find(tenant => tenant.id === (perfilIndependiente.sedeId || perfilIndependiente.id))
    || perfilIndependiente;
  const independentModules = getAccountSaasModules(tenantActivo);
  const isBasicIndependentProfile = !getSaasModulesForRole('independent')
    .some(({ key }) => getSaasModuleState(independentModules, key) === 'active');
  const independentQuickTurnEnabled = tenantActivo?.quick_turn_enabled === true
    && getSaasModuleState(independentModules, 'quickTurn') === 'active';
  const showDeveloperAccount = shouldShowDeveloperAccount(tenantActivo, currentTime);

  const urlWhatsappIndep = `https://wa.me/${devConfig?.whatsappSoporte || '573001234567'}?text=${encodeURIComponent(`Hola, soy ${perfilIndependiente.propietario} de la barbería independiente "${perfilIndependiente.nombreBarberia}" y deseo gestionar mi renovación o soporte.`)}`;

  const nombrePropLimpio = (perfilIndependiente.propietario || '').trim().toLowerCase();
  const nombreBarberiaIndepLimpio = (perfilIndependiente.nombreBarberia || '').trim().toLowerCase();

  const misCitasIndependiente = citas.filter(c => {
    const appointmentEntityId = c.bookingEntityId || c.booking_entity_id;
    if (appointmentEntityId) return appointmentEntityId === perfilIndependiente.id;
    return !supabaseConfigured && (c.barbero || '').trim().toLowerCase() === `${nombrePropLimpio} (${nombreBarberiaIndepLimpio})`;
  });

  const hoy = fechaLocalIso();
  const mesActual = hoy.slice(0, 7);
  const ingresosHoy = sumPaidAppointments(misCitasIndependiente, date => date === hoy);
  const ingresosMes = sumPaidAppointments(misCitasIndependiente, date => date.startsWith(mesActual));
  const ingresosTotales = ingresosMes;
  const daysInMonth = new Date(Number(mesActual.slice(0, 4)), Number(mesActual.slice(5, 7)), 0).getDate();
  const rentValue = Number(chairRentValue) || 0;
  const chairCostToday = !perfilIndependiente.showChairRent ? 0
    : chairRentType === 'percentage' ? ingresosHoy * rentValue / 100
      : chairRentType === 'daily' ? rentValue
        : chairRentType === 'weekly' ? rentValue / 7
          : rentValue / daysInMonth;
  const chairCostMonth = !perfilIndependiente.showChairRent ? 0
    : chairRentType === 'percentage' ? ingresosMes * rentValue / 100
      : chairRentType === 'daily' ? rentValue * daysInMonth
        : chairRentType === 'weekly' ? rentValue * daysInMonth / 7
          : rentValue;
  const independentSuppliesSpentToday = independentSupplies
    .filter(supply => supply.purchasedAt === fechaLocalIso(new Date(currentTime)))
    .reduce((total, supply) => total + (Number(supply.price) || 0), 0);
  const independentBookingUrl = `${window.location.origin}${window.location.pathname}?codigo=${encodeURIComponent(perfilIndependiente.codigoPublico || perfilIndependiente.id)}`;

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(`gol_cut_client_notes:${independentProfileStorageId}`) || '[]');
      setClientNotes(Array.isArray(saved) ? saved : []);
    } catch (error) {
      setIndependentProfileError(`No se pudo leer la cartera local: ${error.message}`);
    }
    setPersonalGoals(Array.isArray(perfilIndependiente.personalGoals) ? perfilIndependiente.personalGoals : []);
    setIndependentSupplies(Array.isArray(perfilIndependiente.independentSupplies) ? perfilIndependiente.independentSupplies : []);
    setChairRentType(perfilIndependiente.chairRentType || 'monthly');
    setChairRentValue(perfilIndependiente.chairRentValue || 0);
  }, [independentProfileStorageId, perfilIndependiente.personalGoals, perfilIndependiente.independentSupplies, perfilIndependiente.chairRentType, perfilIndependiente.chairRentValue]);

  const actualizarPerfilActual = (nuevoPerfil) => {
    const actualizados = perfilesIndependientes.map(pi => pi.id === nuevoPerfil.id ? nuevoPerfil : pi);
    setPerfilesIndependientes(actualizados);
  };

  const guardarCamposPerfilIndependiente = async (fields, clientFields) => {
    const result = await onSaveProfileFields(perfilIndependiente, fields);
    if (clientFields) actualizarPerfilActual({ ...perfilIndependiente, ...clientFields });
    setIndependentProfileError(result.warning || '');
  };

  const saveClientNotes = (notes) => {
    try {
      localStorage.setItem(`gol_cut_client_notes:${independentProfileStorageId}`, JSON.stringify(notes));
      setClientNotes(notes);
      setIndependentProfileError('');
    } catch (error) {
      setIndependentProfileError(`No se pudo guardar la cartera local: ${error.message}`);
    }
  };

  const handleSaveClientNote = (event) => {
    event.preventDefault();
    if (!newClientName.trim() || !newClientNote.trim()) return;
    saveClientNotes([...clientNotes, {
      id: `client-note-${Date.now()}`,
      name: newClientName.trim(),
      phone: newClientPhone.trim(),
      note: newClientNote.trim()
    }]);
    setNewClientName('');
    setNewClientPhone('');
    setNewClientNote('');
  };

  const handleCreatePersonalGoal = async (event) => {
    event.preventDefault();
    const name = newGoalName.trim();
    const target = Number(newGoalTarget);
    const saved = Number(newGoalSaved);
    if (!name || !Number.isFinite(target) || target <= 0 || !Number.isFinite(saved) || saved < 0) {
      setIndependentProfileError('Ingresa una meta y un ahorro válido.');
      return;
    }
    const updated = [...personalGoals, { id: `goal-${Date.now()}`, name, target, saved }];
    setPersonalGoals(updated);
    await guardarCamposPerfilIndependiente({ personal_goals: updated }, { personalGoals: updated });
    setNewGoalName('');
    setNewGoalTarget('');
    setNewGoalSaved('');
  };

  const handleDeletePersonalGoal = async (goalId) => {
    const updated = personalGoals.filter(goal => goal.id !== goalId);
    setPersonalGoals(updated);
    await guardarCamposPerfilIndependiente({ personal_goals: updated }, { personalGoals: updated });
  };

  const handleSaveChairRent = async (event) => {
    event.preventDefault();
    const amount = Number(chairRentValue);
    if (!Number.isFinite(amount) || amount < 0) {
      setIndependentProfileError('Ingresa un valor de puesto válido.');
      return;
    }
    await guardarCamposPerfilIndependiente({
      chair_rent_type: chairRentType,
      chair_rent_value: amount
    }, { chairRentType, chairRentValue: amount });
  };

  const handleSaveIndependentSupply = async (event) => {
    event.preventDefault();
    const name = newIndependentSupplyName.trim();
    const price = Number(newIndependentSupplyPrice);
    if (!name || !Number.isFinite(price) || price < 0) {
      setIndependentProfileError('Ingresa el nombre y un precio válido para el insumo.');
      return;
    }
    const updated = [...independentSupplies, {
      id: `independent-supply-${Date.now()}`,
      name,
      price,
      purchasedAt: fechaLocalIso(new Date(currentTime))
    }];
    try {
      if (!onSaveSupplies) throw new Error('No está disponible la persistencia del espacio de insumos.');
      await onSaveSupplies(perfilIndependiente, updated);
      setIndependentSupplies(updated);
      setNewIndependentSupplyName('');
      setNewIndependentSupplyPrice('');
      setIndependentProfileError('');
    } catch (error) {
      setIndependentProfileError(error.message || 'No se pudo guardar el insumo.');
    }
  };

  const handleRemoveIndependentSupply = async (supplyId) => {
    const updated = independentSupplies.filter(supply => supply.id !== supplyId);
    try {
      if (!onSaveSupplies) throw new Error('No está disponible la persistencia del espacio de insumos.');
      await onSaveSupplies(perfilIndependiente, updated);
      setIndependentSupplies(updated);
      setIndependentProfileError('');
    } catch (error) {
      setIndependentProfileError(error.message || 'No se pudo eliminar el insumo.');
    }
  };

  const handleCrearServicioPropio = (e) => {
    e.preventDefault();
    if (!servicioNombre.trim()) return;

    const nuevoServ = {
      id: 'si' + Date.now(),
      nombre: servicioNombre.trim(),
      precio: Number(servicioPrecio),
      duracion: servicioDuracion
    };

    const actualizado = {
      ...perfilIndependiente,
      serviciosPropios: [...perfilIndependiente.serviciosPropios, nuevoServ]
    };
    actualizarPerfilActual(actualizado);

    setServicioNombre('');
    setServicioPrecio('');
    alert(`¡Corte "${nuevoServ.nombre}" creado exitosamente!`);
  };

  const handleEliminarServicioPropio = (id, nombre) => {
    if (window.confirm(`¿Desea eliminar el corte "${nombre}" de su catálogo?`)) {
      const actualizado = {
        ...perfilIndependiente,
        serviciosPropios: perfilIndependiente.serviciosPropios.filter(s => s.id !== id)
      };
      actualizarPerfilActual(actualizado);
    }
  };

  const handleTogglePausarAgendaIndep = () => {
    const nuevoEstado = !perfilIndependiente.agendaPausada;
    const actualizado = {
      ...perfilIndependiente,
      agendaPausada: nuevoEstado
    };
    actualizarPerfilActual(actualizado);
    alert(nuevoEstado ? 'Su agenda independiente ha sido PAUSADA. Los clientes verán aviso de disculpa.' : 'Su agenda independiente ha sido ACTIVADA.');
  };

  const handleGuardarMensajePausaIndep = (e) => {
    e.preventDefault();
    alert('¡Mensaje de ausencia actualizado correctamente para sus clientes!');
  };

  const handleChangeIndependentPassword = async (event) => {
    event.preventDefault();
    if (nuevaClaveIndependiente.length < 8 || nuevaClaveIndependiente !== confirmarClaveIndependiente) {
      alert(nuevaClaveIndependiente.length < 8
        ? 'La nueva contraseña debe tener al menos 8 caracteres.'
        : 'Las contraseñas no coinciden.');
      return;
    }
    try {
      const { error } = await supabase.auth.updateUser({ password: nuevaClaveIndependiente });
      if (error) throw error;
    } catch (error) {
      alert(error.message || 'No se pudo cambiar la contraseña.');
      return;
    }
    try {
      const result = await requestStaffApi('/api/staff/credentials', {
        method: 'PATCH',
        body: JSON.stringify({ action: 'password-updated' })
      });
      actualizarPerfilActual({ ...perfilIndependiente, passwordChangedAt: result.passwordChangedAt });
      setNuevaClaveIndependiente('');
      setConfirmarClaveIndependiente('');
      alert('La contraseña se actualizó correctamente.');
    } catch (error) {
      alert(`La contraseña cambió, pero no se pudo registrar la fecha del cambio: ${error.message}`);
    }
  };

  const handleSeleccionarServicioCatalogo = (nombre) => {
    setServicioSeleccionado(nombre);
    const s = perfilIndependiente.serviciosPropios.find(item => item.nombre === nombre);
    if (s) setPrecioCobro(s.precio);
  };

  const handleCobroIndependiente = (e) => {
    e.preventDefault();
    if (!independentQuickTurnEnabled) return;
    const nueva = {
      id: 'c' + Date.now(),
      cliente: metodoPago === 'transferencia' ? 'Cliente (Pago por Transferencia)' : 'Cliente Presencial (Efectivo)',
      tipoCobro: 'sin_cita',
      barbero: `${perfilIndependiente.propietario} (${perfilIndependiente.nombreBarberia})`,
      servicio: servicioSeleccionado,
      fecha: fechaLocalIso(),
      hora: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      precio: Number(precioCobro),
      estado: 'completada',
      metodoPago,
      registradoEnApp: true,
      motivoCancelacion: null
    };
    onCrearCita(nueva, perfilIndependiente.id)
      .then(() => alert('Cobro registrado en tu caja independiente.'))
      .catch(error => alert(error.message || 'No se pudo registrar el cobro.'));
  };

  const handleEstadoCitaIndep = async (id, nuevoEstado) => {
    try {
      await onActualizarCita(id, { estado: nuevoEstado, registradoEnApp: true });
    } catch (error) {
      alert(error.message || 'No se pudo actualizar la cita.');
    }
  };

  const handleEliminarCitaIndep = (id) => {
    if (window.confirm('¿Desea anular o eliminar esta cita de su lista?')) {
      onEliminarCita(id).catch(error => alert(error.message || 'No se pudo eliminar la cita.'));
    }
  };

  const handleConfirmarCancelacionIndep = (e) => {
    e.preventDefault();
    if (!citaACancelarIndep) return;
    const justificacionFinal = motivoPresetIndep === 'Otro motivo...' ? motivoLibreIndep.trim() : motivoPresetIndep;

    onActualizarCita(citaACancelarIndep.id, {
      estado: 'cancelada',
      motivoCancelacion: justificacionFinal
    }).catch(error => alert(error.message || 'No se pudo cancelar la cita.'));

    setCitaACancelarIndep(null);
    setMotivoLibreIndep('');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', width: '100%', boxSizing: 'border-box' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(245, 158, 11, 0.2)', paddingBottom: '12px', gap: '8px' }}>
        <div>
          <h2 style={{ fontSize: '20px', fontWeight: 'bold', color: '#fbbf24', margin: 0 }}>⭐ {perfilIndependiente.nombreBarberia} ({perfilIndependiente.propietario})</h2>
          <p style={{ color: '#94a3b8', fontSize: '11px', margin: '2px 0 0 0' }}>
            Suscripción: <strong style={{ color: '#38bdf8' }}>{etiquetaSuscripcion(perfilIndependiente)}</strong>
            {!supabaseConfigured && <> | La contraseña no se muestra en pantalla.</>}
          </p>
          <CodigoBusqueda codigo={perfilIndependiente.codigoPublico || perfilIndependiente.id} />
          <LogoUploader
            nombre={perfilIndependiente.nombreBarberia}
            logo={perfilIndependiente.logo || ''}
            onChange={logo => onSaveLogo
              ? onSaveLogo(perfilIndependiente, logo)
              : actualizarPerfilActual({ ...perfilIndependiente, logo })}
          />
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          {activeRole !== 'evaluador' && activeRole !== 'sucursal_demo' && (
            <a href={urlWhatsappIndep} target="_blank" rel="noopener noreferrer" style={{ backgroundColor: '#059669', color: '#fff', textDecoration: 'none', padding: '8px 12px', borderRadius: '6px', fontSize: '11px', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <MessageCircle style={{ width: '14px', height: '14px' }} /> WhatsApp Soporte / Renovar
            </a>
          )}
          <button type="button" onClick={onCerrarSesion} style={{ padding: '8px 12px', backgroundColor: '#334155', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '11px' }}>Salir</button>
        </div>
      </div>

      {!isBasicIndependentProfile && <RoleGuide role="independent" />}
      {showPlanInfo && (
        <MembershipInfoCard
          planName={perfilIndependiente.membershipPlanName}
          priceCop={perfilIndependiente.priceCop}
          expiresAt={perfilIndependiente.expiresAt}
          maxBarbers={perfilIndependiente.maxBarbers}
          supportUrl={activeRole !== 'evaluador' && activeRole !== 'sucursal_demo' ? urlWhatsappIndep : ''}
        />
      )}
      {!isDeveloperView && (
        <SubscriptionRenewalPanel
          targetId={perfilIndependiente.id}
          targetKind="booking_entity"
          developerConfig={platformDeveloperConfig}
          onRedeem={onRedeemSubscription}
          subscriptionExpiresAt={perfilIndependiente?.subscription_expires_at}
          currentTime={currentTime}
          visible={activeRole === 'barbero_independiente'}
          showDeveloperAccount={showDeveloperAccount}
        />
      )}
      {independentSelfManagementVisible && (
        <section aria-label="Espacio de autogestión" style={{ backgroundColor: '#0f172a', border: '1px solid #3b82f6', borderRadius: '10px', padding: '12px', display: 'grid', gap: '6px' }}>
          <h3 style={{ margin: 0, color: '#93c5fd', fontSize: '13px' }}>Espacio de autogestión</h3>
          <p style={{ margin: 0, color: '#cbd5e1', fontSize: '10px' }}>Este espacio fue habilitado por el desarrollador para tu perfil. Aquí puedes gestionar tu agenda, clientes, metas e ingresos.</p>
          <p style={{ margin: 0, color: '#a5b4fc', fontSize: '10px' }}>
            {independentSelfManagement.paused
              ? `Temporizador pausado (${formatRemainingTime(independentSelfManagementRemaining)})`
              : `Tiempo disponible: ${formatRemainingTime(independentSelfManagementRemaining)}`}
          </p>
        </section>
      )}
      {perfilIndependiente.independentSuppliesEnabled === true && (
        <section aria-label="Espacio de insumos" style={{ backgroundColor: '#0f172a', border: '1px solid #3b82f6', borderRadius: '10px', padding: '12px', display: 'grid', gap: '9px' }}>
          <div>
            <h3 style={{ margin: 0, color: '#93c5fd', fontSize: '13px' }}>Espacio de insumos</h3>
            <p style={{ margin: '4px 0 0', color: '#94a3b8', fontSize: '10px' }}>Registra compras y consulta el total de insumos de hoy, separado de tu caja.</p>
          </div>
          <form onSubmit={handleSaveIndependentSupply} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '7px' }}>
            <input aria-label="Nombre del insumo independiente" value={newIndependentSupplyName} onChange={event => setNewIndependentSupplyName(event.target.value)} placeholder="Nombre del producto/insumo" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '10px' }} />
            <input aria-label="Precio del insumo independiente" type="number" min="0" value={newIndependentSupplyPrice} onChange={event => setNewIndependentSupplyPrice(event.target.value)} placeholder="Precio COP" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '10px' }} />
            <button type="submit" style={{ backgroundColor: '#2563eb', color: '#fff', border: 0, borderRadius: '5px', padding: '7px 10px', fontWeight: 'bold', cursor: 'pointer' }}>Guardar insumo</button>
          </form>
          {independentSupplies.map(supply => (
            <div key={supply.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', color: '#cbd5e1', fontSize: '10px', borderTop: '1px solid #1e293b', paddingTop: '6px' }}>
              <span>{supply.name} · ${(Number(supply.price) || 0).toLocaleString('es-CO')}</span>
              <button type="button" onClick={() => handleRemoveIndependentSupply(supply.id)} style={{ backgroundColor: '#7f1d1d', color: '#fecaca', border: 0, borderRadius: '4px', padding: '4px 7px', cursor: 'pointer' }}>Eliminar</button>
            </div>
          ))}
          <p style={{ margin: 0, color: '#cbd5e1', fontSize: '10px' }}>Insumos comprados hoy: <strong style={{ color: '#fbbf24' }}>${independentSuppliesSpentToday.toLocaleString('es-CO')}</strong></p>
          {independentProfileError && <p role="alert" style={{ margin: 0, color: '#fca5a5', fontSize: '10px' }}>{independentProfileError}</p>}
        </section>
      )}
      {!isBasicIndependentProfile && supabaseConfigured && !isDeveloperView && (
        <RealtimeAppointmentAlerts
          entityId={perfilIndependiente.id}
          onAppointmentReceived={onAppointmentReceived}
        />
      )}

      <SaasModuleAccess modules={independentModules} moduleKey="shareBookingLink" label="Compartir enlace para agendar">
        <section style={{ backgroundColor: '#0f172a', border: '1px solid #3b82f6', borderRadius: '10px', padding: '12px' }}>
          <h3 style={{ margin: '0 0 8px', color: '#93c5fd', fontSize: '13px' }}>Comparte tu agenda de reservas</h3>
          <p style={{ margin: '0 0 8px', color: '#cbd5e1', fontSize: '10px', wordBreak: 'break-all' }}>{independentBookingUrl}</p>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <a href={`https://wa.me/?text=${encodeURIComponent(`Agenda tu cita conmigo: ${independentBookingUrl}`)}`} target="_blank" rel="noopener noreferrer" style={{ backgroundColor: '#059669', color: '#fff', textDecoration: 'none', padding: '7px 10px', borderRadius: '5px', fontSize: '10px', fontWeight: 'bold' }}>Compartir por WhatsApp</a>
            <button type="button" onClick={async () => {
              try {
                if (!navigator.clipboard?.writeText) throw new Error('El navegador no permite copiar; selecciona el enlace manualmente.');
                await navigator.clipboard.writeText(independentBookingUrl);
                setShareLinkCopied(true);
              } catch (error) {
                alert(error.message || 'No se pudo copiar el enlace.');
              }
            }} style={{ backgroundColor: '#334155', color: '#fff', border: 0, borderRadius: '5px', padding: '7px 10px', fontSize: '10px', cursor: 'pointer' }}>
              {shareLinkCopied ? 'Enlace copiado para Instagram' : 'Copiar enlace para Instagram'}
            </button>
          </div>
        </section>
      </SaasModuleAccess>

      <SaasModuleAccess
        modules={independentModules}
        moduleKey="clientPortfolio"
        label="Cartera y notas de cliente"
        lockedMessage="Sube al plan Superior o contacta al desarrollador para activarlo."
      >
        <section style={{ backgroundColor: '#0f172a', border: '1px solid #334155', borderRadius: '10px', padding: '12px' }}>
          <h3 style={{ margin: '0 0 8px', color: '#fbbf24', fontSize: '13px' }}>Cartera y notas de cliente</h3>
          <form onSubmit={handleSaveClientNote} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '7px' }}>
            <input aria-label="Nombre del cliente de la cartera" value={newClientName} onChange={event => setNewClientName(event.target.value)} placeholder="Nombre del cliente" required style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '10px' }} />
            <input aria-label="Teléfono del cliente de la cartera" value={newClientPhone} onChange={event => setNewClientPhone(event.target.value)} placeholder="Teléfono (opcional)" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '10px' }} />
            <input aria-label="Nota del cliente" value={newClientNote} onChange={event => setNewClientNote(event.target.value)} placeholder="Nota / preferencia" required style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '10px' }} />
            <button type="submit" style={{ backgroundColor: '#3b82f6', color: '#fff', border: 0, borderRadius: '5px', padding: '7px', cursor: 'pointer', fontWeight: 'bold' }}>Guardar nota</button>
          </form>
          <div style={{ display: 'grid', gap: '6px', marginTop: '8px' }}>
            {clientNotes.map(client => (
              <div key={client.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', alignItems: 'center', color: '#cbd5e1', fontSize: '10px', borderTop: '1px solid #1e293b', paddingTop: '6px' }}>
                <span>{client.name}{client.phone ? ` · ${client.phone}` : ''} — {client.note}</span>
                <button type="button" onClick={() => saveClientNotes(clientNotes.filter(item => item.id !== client.id))} style={{ backgroundColor: '#7f1d1d', color: '#fecaca', border: 0, borderRadius: '4px', padding: '4px 7px', cursor: 'pointer' }}>Eliminar</button>
              </div>
            ))}
            {!clientNotes.length && <span style={{ color: '#94a3b8', fontSize: '10px' }}>Aún no hay notas guardadas.</span>}
          </div>
        </section>
      </SaasModuleAccess>

      <SaasModuleAccess
        modules={independentModules}
        moduleKey="savingsGoals"
        label="Metas y bolsillos de ahorro"
        lockedMessage="Sube al plan Superior o contacta al desarrollador para activarlo."
      >
        <section style={{ backgroundColor: '#0f172a', border: '1px solid #a855f7', borderRadius: '10px', padding: '12px' }}>
          <h3 style={{ margin: '0 0 8px', color: '#d8b4fe', fontSize: '13px' }}>Metas y bolsillos de ahorro</h3>
          <form onSubmit={handleCreatePersonalGoal} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '7px' }}>
            <input aria-label="Nombre de la meta de ahorro" value={newGoalName} onChange={event => setNewGoalName(event.target.value)} placeholder="Meta / bolsillo" required style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '10px' }} />
            <input aria-label="Objetivo de la meta de ahorro" type="number" min="1" value={newGoalTarget} onChange={event => setNewGoalTarget(event.target.value)} placeholder="Objetivo COP" required style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '10px' }} />
            <input aria-label="Ahorro acumulado de la meta" type="number" min="0" value={newGoalSaved} onChange={event => setNewGoalSaved(event.target.value)} placeholder="Ahorrado COP" required style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '10px' }} />
            <button type="submit" style={{ backgroundColor: '#7e22ce', color: '#fff', border: 0, borderRadius: '5px', padding: '7px', cursor: 'pointer', fontWeight: 'bold' }}>Guardar meta</button>
          </form>
          <div style={{ display: 'grid', gap: '6px', marginTop: '8px' }}>
            {personalGoals.map(goal => (
              <div key={goal.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', color: '#e9d5ff', fontSize: '10px', borderTop: '1px solid #334155', paddingTop: '6px' }}>
                <span>{goal.name}: ${(Number(goal.saved) || 0).toLocaleString('es-CO')} / ${(Number(goal.target) || 0).toLocaleString('es-CO')}</span>
                <button type="button" onClick={() => handleDeletePersonalGoal(goal.id)} style={{ backgroundColor: '#7f1d1d', color: '#fecaca', border: 0, borderRadius: '4px', padding: '4px 7px', cursor: 'pointer' }}>Eliminar</button>
              </div>
            ))}
          </div>
          {independentProfileError && <p role="alert" style={{ color: '#fca5a5', fontSize: '10px', margin: '8px 0 0' }}>{independentProfileError}</p>}
        </section>
      </SaasModuleAccess>

      {supabaseConfigured && !isDeveloperView && (
        <section style={{ backgroundColor: '#0f172a', border: '1px solid #334155', borderRadius: '10px', padding: '12px' }}>
          <h3 style={{ margin: '0 0 8px', color: '#fbbf24', fontSize: '12px' }}>Datos de acceso</h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px' }}>
            <input aria-label="Usuario independiente" value={perfilIndependiente.username || ''} readOnly placeholder="Usuario" style={{ backgroundColor: '#020617', color: '#cbd5e1', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '11px' }} />
            <input aria-label="Correo independiente" type="email" value={perfilIndependiente.email || ''} readOnly placeholder="Correo" style={{ backgroundColor: '#020617', color: '#cbd5e1', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '11px' }} />
          </div>
          <form onSubmit={handleChangeIndependentPassword} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px', marginTop: '8px' }}>
            <input aria-label="Nueva contraseña independiente" type="password" autoComplete="new-password" value={nuevaClaveIndependiente} onChange={event => setNuevaClaveIndependiente(event.target.value)} minLength={8} required placeholder="Nueva contraseña (mínimo 8 caracteres)" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '11px' }} />
            <input aria-label="Confirmar contraseña independiente" type="password" autoComplete="new-password" value={confirmarClaveIndependiente} onChange={event => setConfirmarClaveIndependiente(event.target.value)} minLength={8} required placeholder="Confirmar nueva contraseña" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '11px' }} />
            <button type="submit" disabled={barberoBloqueado(perfilIndependiente)} style={{ backgroundColor: barberoBloqueado(perfilIndependiente) ? '#475569' : '#3b82f6', color: '#fff', border: 'none', borderRadius: '5px', padding: '7px', fontSize: '11px', fontWeight: 'bold' }}>Cambiar contraseña</button>
          </form>
        </section>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px' }}>
        <SaasModuleAccess modules={independentModules} moduleKey="incomeConsolidation" label="Consolidar ganancias">
        <div style={{ backgroundColor: '#0f172a', border: '1px solid #059669', padding: '14px', borderRadius: '10px' }}>
          <span style={{ fontSize: '11px', color: '#34d399', fontWeight: 'bold' }}>💰 Consolidado Ganancias Hoy</span>
          <p style={{ fontSize: '24px', fontWeight: 'bold', margin: '4px 0 0 0', color: '#34d399' }}>${ingresosHoy.toLocaleString()}</p>
        </div>
        </SaasModuleAccess>
        <SaasModuleAccess modules={independentModules} moduleKey="viewIncome" label="Ver mis ingresos">
        <div style={{ backgroundColor: '#0f172a', border: '1px solid #059669', padding: '14px', borderRadius: '10px' }}>
          <span style={{ fontSize: '11px', color: '#34d399', fontWeight: 'bold' }}>💰 Mis Ingresos Mes Actual (Caja)</span>
          <p style={{ fontSize: '24px', fontWeight: 'bold', margin: '4px 0 0 0', color: '#34d399' }}>${ingresosTotales.toLocaleString()}</p>
        </div>
        </SaasModuleAccess>
        <SaasModuleAccess modules={independentModules} moduleKey="previousMonthIncome" label="Consolidado del mes anterior">
        <div style={{ backgroundColor: '#0f172a', border: '1px solid #3b82f6', padding: '14px', borderRadius: '10px' }}>
          <span style={{ fontSize: '11px', color: '#60a5fa', fontWeight: 'bold' }}>📊 Consolidado Mes Anterior (Comparativa)</span>
          <p style={{ fontSize: '24px', fontWeight: 'bold', margin: '4px 0 0 0', color: '#60a5fa' }}>${(perfilIndependiente.ingresosMesAnterior || 0).toLocaleString()}</p>
        </div>
        </SaasModuleAccess>
        <SaasModuleAccess modules={independentModules} moduleKey="totalAppointments" label="Atenciones totales y citas">
        <div style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.3)', padding: '14px', borderRadius: '10px' }}>
          <span style={{ fontSize: '11px', color: '#fbbf24', fontWeight: 'bold' }}>✂️ Total Atenciones / Citas</span>
          <p style={{ fontSize: '24px', fontWeight: 'bold', margin: '4px 0 0 0' }}>{misCitasIndependiente.length}</p>
        </div>
        </SaasModuleAccess>
      </div>
      {perfilIndependiente.showChairRent && getSaasModuleState(independentModules, 'viewIncome') === 'active' && (
        <section style={{ backgroundColor: '#0f172a', border: '1px solid #f59e0b', borderRadius: '10px', padding: '14px' }}>
          <h3 style={{ margin: '0 0 8px', color: '#fbbf24', fontSize: '13px' }}>Costo y ganancia libre de puesto</h3>
          <form onSubmit={handleSaveChairRent} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px', marginBottom: '10px' }}>
            <label style={{ color: '#cbd5e1', fontSize: '10px' }}>Tipo de cobro
              <select value={chairRentType} onChange={event => setChairRentType(event.target.value)} style={{ display: 'block', width: '100%', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px' }}>
                <option value="daily">Diario</option><option value="weekly">Semanal</option><option value="monthly">Mensual</option><option value="percentage">Porcentaje</option>
              </select>
            </label>
            <label style={{ color: '#cbd5e1', fontSize: '10px' }}>{chairRentType === 'percentage' ? 'Porcentaje (%)' : 'Valor de puesto COP'}
              <input type="number" min="0" value={chairRentValue} onChange={event => setChairRentValue(event.target.value)} style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px' }} />
            </label>
            <button type="submit" style={{ alignSelf: 'end', backgroundColor: '#b45309', color: '#fff', border: 0, borderRadius: '5px', padding: '8px', fontWeight: 'bold', cursor: 'pointer' }}>Guardar pago de puesto</button>
          </form>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '8px' }}>
            <p style={{ margin: 0, color: '#cbd5e1', fontSize: '10px' }}>Hoy · Producido <strong>${ingresosHoy.toLocaleString('es-CO')}</strong> · Puesto <strong>${chairCostToday.toLocaleString('es-CO')}</strong> · Libre <strong style={{ color: '#34d399' }}>${(ingresosHoy - chairCostToday).toLocaleString('es-CO')}</strong></p>
            <p style={{ margin: 0, color: '#cbd5e1', fontSize: '10px' }}>Mes · Producido <strong>${ingresosMes.toLocaleString('es-CO')}</strong> · Puesto <strong>${chairCostMonth.toLocaleString('es-CO')}</strong> · Libre <strong style={{ color: '#34d399' }}>${(ingresosMes - chairCostMonth).toLocaleString('es-CO')}</strong></p>
          </div>
          {independentProfileError && <p role="alert" style={{ color: '#fca5a5', fontSize: '10px', margin: '8px 0 0' }}>{independentProfileError}</p>}
        </section>
      )}

      <SaasModuleAccess modules={independentModules} moduleKey="independentAgendaControl" label="Control de bloqueo de agenda">
      <div style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.3)', padding: '16px', borderRadius: '12px' }}>
        <h3 style={{ fontSize: '14px', color: '#fbbf24', margin: '0 0 10px 0' }}>🛑 Control de Pausa / Bloqueo de Agenda Autónoma</h3>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#020617', padding: '10px', borderRadius: '8px', border: '1px solid #334155' }}>
            <div>
              <span style={{ fontSize: '12px', fontWeight: 'bold', color: '#fff' }}>Estado Agenda: {perfilIndependiente.agendaPausada ? 'Pausada (No Labora Hoy)' : 'Activa (Recibiendo Citas)'}</span>
            </div>
            <button type="button" onClick={handleTogglePausarAgendaIndep} style={{ backgroundColor: perfilIndependiente.agendaPausada ? '#065f46' : '#78350f', color: perfilIndependiente.agendaPausada ? '#34d399' : '#fcd34d', border: 'none', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontSize: '11px', fontWeight: 'bold' }}>
              {perfilIndependiente.agendaPausada ? 'Activar Agenda' : 'Pausar Agenda'}
            </button>
          </div>
          <form onSubmit={handleGuardarMensajePausaIndep} style={{ display: 'flex', gap: '8px' }}>
            <input type="text" value={perfilIndependiente.mensajePausa || ''} onChange={(e) => actualizarPerfilActual({ ...perfilIndependiente, mensajePausa: e.target.value })} placeholder="Mensaje de disculpa para los clientes..." style={{ flex: 1, backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
            <button type="submit" style={{ backgroundColor: '#3b82f6', color: '#fff', border: 'none', padding: '8px 12px', borderRadius: '6px', fontWeight: 'bold', cursor: 'pointer', fontSize: '11px' }}>Guardar Mensaje</button>
          </form>
        </div>
      </div>
      </SaasModuleAccess>

      <div style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.3)', padding: '16px', borderRadius: '12px' }}>
        <h3 style={{ fontSize: '14px', color: '#fbbf24', margin: '0 0 10px 0' }}>📅 Citas Agendadas por Clientes (En Tiempo Real)</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '12px' }}>
          {misCitasIndependiente.length > 0 ? (
            misCitasIndependiente.map(c => (
              <div key={c.id} style={{ backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '10px', padding: '12px', boxSizing: 'border-box' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <h4 style={{ margin: 0, color: '#fff', fontSize: '13px' }}>{c.cliente}</h4>
                    <p style={{ margin: '2px 0', color: '#fbbf24', fontSize: '11px' }}>{c.servicio}</p>
                  </div>
                  <span style={{ fontSize: '10px', padding: '2px 6px', borderRadius: '4px', backgroundColor: c.estado === 'completada' ? 'rgba(52, 211, 153, 0.2)' : 'rgba(245, 158, 11, 0.2)', color: c.estado === 'completada' ? '#34d399' : '#fbbf24', fontWeight: 'bold' }}>
                    {c.estado}
                  </span>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: '#94a3b8', borderTop: '1px solid #1e293b', paddingTop: '6px', marginTop: '6px' }}>
                  <span>{c.fecha} - {c.hora}</span>
                  <span style={{ color: '#34d399', fontWeight: 'bold' }}>${(c.precio || 0).toLocaleString()}</span>
                </div>
                {!isBasicIndependentProfile && (() => {
                  const history = summarizeRecentClientHistory(misCitasIndependiente, c.cliente);
                  return history && <p style={{ margin: '6px 0 0', color: '#94a3b8', fontSize: '9px' }}>Últimas citas del cliente: {history.completed} completadas · {history.cancelled} anuladas.</p>;
                })()}

                <div style={{ display: 'flex', gap: '6px', marginTop: '8px' }}>
                  {c.estado !== 'completada' && c.estado !== 'cancelada' && (
                    <button 
                      type="button"
                      onClick={() => handleEstadoCitaIndep(c.id, 'completada')} 
                      style={{ flex: 1, padding: '6px', backgroundColor: '#064e3b', color: '#34d399', border: '1px solid #059669', borderRadius: '4px', fontWeight: 'bold', cursor: 'pointer', fontSize: '10px' }}
                    >
                      Atendido
                    </button>
                  )}
                  {c.estado !== 'cancelada' && c.estado !== 'completada' && (
                    <button 
                      type="button"
                      onClick={() => setCitaACancelarIndep(c)} 
                      style={{ padding: '6px 8px', backgroundColor: '#450a0a', color: '#f87171', border: '1px solid #ef4444', borderRadius: '4px', fontWeight: 'bold', cursor: 'pointer', fontSize: '10px' }}
                    >
                      Anular
                    </button>
                  )}
                  <button type="button" onClick={() => handleEliminarCitaIndep(c.id)} style={{ backgroundColor: '#334155', color: '#f87171', border: '1px solid #64748b', padding: '6px 8px', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>
                    Eliminar
                  </button>
                </div>
              </div>
            ))
          ) : (
            <div style={{ gridColumn: '1 / -1', padding: '16px', textAlign: 'center', color: '#94a3b8', fontSize: '12px' }}>
              No tienes citas agendadas aún.
            </div>
          )}
        </div>
      </div>

      <div style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.3)', padding: '16px', borderRadius: '12px' }}>
        <h3 style={{ fontSize: '14px', color: '#fbbf24', margin: '0 0 10px 0', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <PlusSquare style={{ width: '16px', height: '16px' }} /> Crear y Gestionar Mis Propios Cortes
        </h3>
        <form onSubmit={handleCrearServicioPropio} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px' }}>
          <input type="text" placeholder="Nombre del corte..." value={servicioNombre} onChange={(e) => setServicioNombre(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} required />
          <input type="number" placeholder="Precio ($)" value={servicioPrecio} onChange={(e) => setServicioPrecio(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} required />
          <input type="text" placeholder="Duración (Ej: 30 min)" value={servicioDuracion} onChange={(e) => setServicioDuracion(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          <button type="submit" style={{ backgroundColor: '#f59e0b', color: '#020617', fontWeight: 'bold', padding: '8px', borderRadius: '6px', border: 'none', cursor: 'pointer', fontSize: '11px' }}>Guardar Corte</button>
        </form>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '12px' }}>
          {perfilIndependiente.serviciosPropios.map(s => (
            <div key={s.id} style={{ backgroundColor: '#020617', border: '1px solid #334155', padding: '8px 12px', borderRadius: '8px', fontSize: '11px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <div>
                <span style={{ color: '#fff', fontWeight: 'bold' }}>{s.nombre}</span> <span style={{ color: '#34d399' }}>${s.precio.toLocaleString()}</span> ({s.duracion})
              </div>
              <button type="button" onClick={() => handleEliminarServicioPropio(s.id, s.nombre)} style={{ backgroundColor: '#450a0a', color: '#f87171', border: 'none', padding: '2px 6px', borderRadius: '4px', cursor: 'pointer', fontSize: '10px' }}>✕</button>
            </div>
          ))}
        </div>
      </div>

      {independentQuickTurnEnabled && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '8px' }}>
          <button type="button" aria-expanded={quickChargeExpanded} onClick={() => setQuickChargeExpanded(expanded => !expanded)} style={{ padding: '10px 14px', fontSize: '0.88rem', fontWeight: '600', border: '1px solid rgba(212, 175, 55, 0.55)', background: '#1a1a1a', color: '#f3f4f6', borderRadius: '8px', cursor: 'pointer' }}>
            {quickChargeExpanded ? 'Cerrar turno rápido' : '＋ Turno rápido / sin celular'}
          </button>
          {quickChargeExpanded && (
            <section aria-label="Registrar turno rápido sin celular" style={{ width: '100%', backgroundColor: '#0f172a', border: '1px solid #334155', padding: '10px', borderRadius: '8px', boxSizing: 'border-box' }}>
              <form onSubmit={handleCobroIndependiente} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px' }}>
                <select value={servicioSeleccionado} onChange={(e) => handleSeleccionarServicioCatalogo(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }}>
                  {perfilIndependiente.serviciosPropios.map(s => <option key={s.id} value={s.nombre}>{s.nombre}</option>)}
                </select>
                <input type="number" value={precioCobro} onChange={(e) => setPrecioCobro(e.target.value)} placeholder="Precio ($)" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} required />
                <select value={metodoPago} onChange={(e) => setMetodoPago(e.target.value)} style={{ backgroundColor: '#020617', color: '#34d399', border: '1px solid #34d399', padding: '8px', borderRadius: '6px', fontSize: '11px', fontWeight: 'bold' }}>
                  <option value="efectivo">💵 Efectivo</option>
                  <option value="transferencia">📱 Transferencia Personal</option>
                </select>
                <button type="submit" style={{ backgroundColor: '#059669', color: '#fff', fontWeight: 'bold', padding: '8px', borderRadius: '6px', border: 'none', cursor: 'pointer', fontSize: '11px' }}>Sumar a mi Caja</button>
              </form>
            </section>
          )}
          {!independentQuickTurnEnabled && getSaasModuleState(independentModules, 'quickTurn') === 'locked'
            && <SaasModuleAccess modules={independentModules} moduleKey="quickTurn" label="Turno rápido / cobro sin cita" />}
        </div>
      )}

      {citaACancelarIndep && (
        <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(2, 6, 23, 0.85)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50, padding: '16px' }}>
          <div style={{ backgroundColor: '#0f172a', border: '1px solid #f43f5e', borderRadius: '16px', maxWidth: '400px', width: '100%', padding: '20px' }}>
            <h3 style={{ margin: '0 0 10px 0', color: '#f43f5e', fontSize: '16px' }}>Anular Cita / Justificar Ausencia</h3>
            <form onSubmit={handleConfirmarCancelacionIndep} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <select value={motivoPresetIndep} onChange={(e) => setMotivoPresetIndep(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '12px' }}>
                <option value="Cliente no asistió">Cliente no asistió a la cita</option>
                <option value="Barbero ausente / calamidad">Barbero ausente / calamidad</option>
                <option value="Otro motivo...">Otro motivo...</option>
              </select>
              {motivoPresetIndep === 'Otro motivo...' && (
                <textarea rows={3} value={motivoLibreIndep} onChange={(e) => setMotivoLibreIndep(e.target.value)} placeholder="Describa el motivo..." style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '12px' }} required />
              )}
              <div style={{ display: 'flex', gap: '8px' }}>
                <button type="button" onClick={() => setCitaACancelarIndep(null)} style={{ flex: 1, backgroundColor: '#334155', color: '#fff', padding: '8px', borderRadius: '6px', border: 'none', cursor: 'pointer' }}>Volver</button>
                <button type="submit" style={{ flex: 1, backgroundColor: '#450a0a', color: '#f87171', border: '1px solid #ef4444', padding: '8px', borderRadius: '6px', fontWeight: 'bold', cursor: 'pointer' }}>Confirmar Anulación</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function VistaAdmin({ usuario, tenantActualParaAdmin, citas, onCrearCita, onActualizarCita, onEliminarCita, currentTime, barberos, setBarberos, productos, setProductos, servicios, setServicios, devConfig, platformDeveloperConfig, onRedeemSubscription, onToggleBarberSelfManagement, licenciaVencida, incentivos, setIncentivos, credencialesAdmin, setCredencialesAdmin, tenantPrincipal, setTenants, tenants, agendaPausadaSede, bookingBlackouts, setBookingBlackouts, chairFeeConfig, setChairFeeConfig, logo, onLogoChange, showPlanInfo = false, membershipPlanName = '', membershipPriceCop = 0, membershipMaxBarbers = 4, membershipExpiresAt }) {
  const [tab, setTab] = useState('resumen');
  const isDeveloperView = usuario?.role === 'superadmin';
  const tenantModules = getAccountSaasModules(tenantActualParaAdmin);
  const isBasicMode = !getSaasModulesForRole('barbershop')
    .some(({ key }) => getSaasModuleState(tenantModules, key) === 'active');
  const barberIncentivesState = getSaasModuleState(tenantModules, 'barberIncentives');
  const servicePricingState = getSaasModuleState(tenantModules, 'servicePricing');
  const inventoryState = getSaasModuleState(tenantModules, 'inventory');
  const scheduleSettingsState = getSaasModuleState(tenantModules, 'scheduleSettings');
  const outsideHoursActivityState = getSaasModuleState(tenantModules, 'outOfHoursActivity');
  const [outsideHoursEvents, setOutsideHoursEvents] = useState([]);
  const [outsideHoursExpanded, setOutsideHoursExpanded] = useState(false);
  const [outsideHoursError, setOutsideHoursError] = useState('');
  const [outsideHoursClearing, setOutsideHoursClearing] = useState(false);
  const [outsideHoursSavingId, setOutsideHoursSavingId] = useState('');
  const [newBarberPlan, setNewBarberPlan] = useState(defaultSubscriptionPlan);
  const tenantActivo = tenantActualParaAdmin || tenantPrincipal;
  const adminBarber = barberos.find(barber => (
    barber.esBarberoAdministrador && barber.sedeId === tenantActivo?.id
  ));
  const adminAsBarberEnabled = Boolean(getSaasModuleState(tenantModules, 'adminAsBarber') === 'active'
    && adminBarber && adminBarber.active !== false && !adminBarber.pausado);
  const adminQuickTurnEnabled = tenantActivo?.quick_turn_enabled === true
    && getSaasModuleState(tenantModules, 'quickTurn') === 'active'
    && getSaasModuleState(tenantModules, 'barberQuickTurns') === 'active';
  const showDeveloperAccount = shouldShowDeveloperAccount(tenantActivo, currentTime);
  const [adminBarberSaving, setAdminBarberSaving] = useState(false);
  const [adminBarberError, setAdminBarberError] = useState('');
  const [selfManagementPermissionSavingId, setSelfManagementPermissionSavingId] = useState('');
  const [selfManagementPermissionError, setSelfManagementPermissionError] = useState('');
  const [adminServiceName, setAdminServiceName] = useState(servicios[0]?.nombre || '');
  const [adminServicePrice, setAdminServicePrice] = useState(Number(servicios[0]?.precio) || 0);
  const [adminPaymentMethod, setAdminPaymentMethod] = useState('efectivo');
  const [adminServiceSaving, setAdminServiceSaving] = useState(false);
  const [adminQuickTurnExpanded, setAdminQuickTurnExpanded] = useState(false);
  const maxBarbersForTenant = Number(tenantActivo?.maxBarbers) || 4;
  const [cashLedger, setCashLedger] = useState(() => {
    const tenantId = tenantActivo?.id || '';
    const loaded = readLocalShopLedger(tenantId);
    return { tenantId, entries: loaded.entries };
  });
  const [cashLedgerError, setCashLedgerError] = useState(() => (
    readLocalShopLedger(tenantActivo?.id || '').error
  ));
  const [cashEntryType, setCashEntryType] = useState('expense');
  const [cashEntryDescription, setCashEntryDescription] = useState('');
  const [cashEntryAmount, setCashEntryAmount] = useState('');
  const contarBarberosActivos = (exceptBarberId) => barberos.filter(barber => (
    barber.sedeId === tenantActivo?.id
    && barber.id !== exceptBarberId
    && barber.active !== false
    && !barber.accessDisabled
    && !barber.accessBlocked
  )).length;

  useEffect(() => {
    const tenantId = tenantActivo?.id || '';
    if (cashLedger.tenantId === tenantId) return;
    const loaded = readLocalShopLedger(tenantId);
    setCashLedger({ tenantId, entries: loaded.entries });
    setCashLedgerError(loaded.error);
  }, [tenantActivo?.id, cashLedger.tenantId]);

  useEffect(() => {
    const tenantId = tenantActivo?.id || '';
    if (!tenantId || cashLedger.tenantId !== tenantId) return;
    try {
      const saved = JSON.parse(localStorage.getItem('gol_cut_shop_cash_ledger_v1') || '{}');
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
        throw new Error('El formato guardado no es válido.');
      }
      localStorage.setItem('gol_cut_shop_cash_ledger_v1', JSON.stringify({
        ...saved,
        [tenantId]: cashLedger.entries
      }));
      setCashLedgerError('');
    } catch (error) {
      setCashLedgerError(`No se pudo guardar la caja local: ${error.message}`);
    }
  }, [cashLedger, tenantActivo?.id]);
  const rechazarPorCupo = async (targetId, targetName) => {
    const message = `Tu membresía actual incluye hasta ${maxBarbersForTenant} barberos. Contacta al desarrollador para ampliar tu plan.`;
    alert(message);
    try {
      await registrarAuditoriaFrontend({
        tenantId: tenantActivo?.id,
        actor: usuario,
        actionType: 'barber_limit_rejected',
        details: {
          target_id: targetId || null,
          target_name: targetName,
          max_barbers: maxBarbersForTenant,
          active_barbers: contarBarberosActivos()
        }
      });
    } catch (error) {
      alert(`No se pudo registrar el evento de cupo en auditoría: ${error.message}`);
    }
  };

  useEffect(() => {
    const availableTabs = ['resumen', 'barberos'];
    if (barberIncentivesState !== 'hidden') availableTabs.push('incentivos');
    if (servicePricingState !== 'hidden') availableTabs.push('servicios');
    if (inventoryState !== 'hidden') availableTabs.push('productos');
    if (scheduleSettingsState !== 'hidden') availableTabs.push('config_admin');
    if (adminAsBarberEnabled) availableTabs.push('mis_motiladas');
    if (!isBasicMode) availableTabs.push('guide');
    if (!availableTabs.includes(tab)) setTab('resumen');
  }, [adminAsBarberEnabled, barberIncentivesState, inventoryState, isBasicMode, scheduleSettingsState, servicePricingState, tab]);

  useEffect(() => {
    if (!supabaseConfigured || !tenantActivo?.id || outsideHoursActivityState !== 'active') return undefined;
    let active = true;
    const loadOutsideHoursEvents = async () => {
      const { data, error } = await supabase
        .from('audit_logs')
        .select('id,actor_name,action_type,details_before_after,created_at')
        .eq('tenant_id', tenantActivo.id)
        .in('action_type', ['barber_out_of_hours_activity', 'barber_out_of_hours_paused', 'barber_out_of_hours_resumed'])
        .order('created_at', { ascending: false })
        .limit(30);
      if (error) throw error;
      if (active) {
        setOutsideHoursEvents(data || []);
        setOutsideHoursError('');
      }
    };
    loadOutsideHoursEvents().catch(error => {
      if (active) setOutsideHoursError(error.message || 'No se pudieron cargar las alertas de horario.');
    });
    const timer = window.setInterval(() => {
      loadOutsideHoursEvents().catch(error => {
        if (active) setOutsideHoursError(error.message || 'No se pudieron actualizar las alertas de horario.');
      });
    }, 30000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [outsideHoursActivityState, tenantActivo?.id]);

  const toggleBarberSelfManagement = async (barber, enabled) => {
    if (tenantActivo?.barberSelfManagementEnabled !== true || barber.esBarberoAdministrador) return;
    setSelfManagementPermissionSavingId(barber.id);
    setSelfManagementPermissionError('');
    try {
      if (!onToggleBarberSelfManagement) throw new Error('No está disponible el control de autogestión.');
      await onToggleBarberSelfManagement(barber, enabled);
    } catch (error) {
      setSelfManagementPermissionError(error.message || 'No se pudo actualizar el permiso de autogestión.');
    } finally {
      setSelfManagementPermissionSavingId('');
    }
  };

  const cambiarPausaFueraHorario = async (barber) => {
    const pause = !barber.outOfHoursPaused;
    if (pause && !window.confirm(`¿Pausar el acceso vinculado de ${barber.nombre} por uso fuera del horario habitual? Esto no modifica pago, vencimiento ni bloqueo de silla.`)) return;
    if (supabaseConfigured && !barber.authUserId) {
      setOutsideHoursError('No se encontró el perfil de Supabase del barbero para guardar esta pausa.');
      return;
    }
    setOutsideHoursSavingId(barber.id);
    setOutsideHoursError('');
    try {
      if (supabaseConfigured) {
        const { data, error } = await supabase
          .from('user_profiles')
          .update({ out_of_hours_paused: pause })
          .eq('id', barber.authUserId)
          .select('id')
          .maybeSingle();
        if (error) throw error;
        if (!data) throw new Error('No se encontró el perfil del barbero para actualizar la pausa.');
      }
      setBarberos(current => current.map(item => item.id === barber.id
        ? { ...item, outOfHoursPaused: pause }
        : item));
      try {
        await registrarAuditoriaFrontend({
          tenantId: tenantActivo.id,
          actor: usuario,
          actionType: pause ? 'barber_out_of_hours_paused' : 'barber_out_of_hours_resumed',
          details: {
            target_id: barber.id,
            target_name: barber.nombre,
            tenant_id: tenantActivo.id,
            out_of_hours_paused: pause
          }
        });
      } catch (auditError) {
        setOutsideHoursError(`La pausa se guardó, pero no se pudo registrar en auditoría: ${auditError.message}`);
      }
    } catch (error) {
      setOutsideHoursError(error.message || 'No se pudo actualizar la pausa por horario.');
    } finally {
      setOutsideHoursSavingId('');
    }
  };

  const [nuevoUserAdmin, setNuevoUserAdmin] = useState(tenantActivo.usernameAdmin || credencialesAdmin.username);
  const [nuevoPassAdmin, setNuevoPassAdmin] = useState(tenantActivo.passwordAdmin || credencialesAdmin.password);
  const [nuevoNombreAdmin, setNuevoNombreAdmin] = useState(tenantActivo.dueno || credencialesAdmin.nombre);
  const [nuevaClaveAdmin, setNuevaClaveAdmin] = useState('');
  const [confirmarClaveAdmin, setConfirmarClaveAdmin] = useState('');

  const [nombreNegocioInput, setNombreNegocioInput] = useState(tenantActivo.nombreBarberia);
  const [blackoutDate, setBlackoutDate] = useState(fechaLocalIso());
  const [blackoutShift, setBlackoutShift] = useState('Mañana');

  const [citaAReasignar, setCitaAReasignar] = useState(null);
  const [nuevoBarberoDestino, setNuevoBarberoDestino] = useState(barberos[0]?.nombre || '');

  const [nombreServ, setNombreServ] = useState('');
  const [precioServ, setPrecioServ] = useState('');
  const [duracionServ, setDuracionServ] = useState('30 min');

  const [nuevoNombreBarbero, setNuevoNombreBarbero] = useState('');
  const [nuevoUsernameBarbero, setNuevoUsernameBarbero] = useState('');
  const [nuevaClaveBarbero, setNuevaClaveBarbero] = useState('');
  const [nuevoEmailBarbero, setNuevoEmailBarbero] = useState('');
  const [especialidad, setEspecialidad] = useState('');

  const [nombreProd, setNombreProd] = useState('');
  const [precioProd, setPrecioProd] = useState('');
  const [stockProd, setStockProd] = useState('');

  const [nuevoIncTitulo, setNuevoIncTitulo] = useState('');
  const [nuevoIncTipo, setNuevoIncTipo] = useState('cumpleanos');
  const [nuevoIncDesc, setNuevoIncDesc] = useState('');
  const [nuevoIncPorcentaje, setNuevoIncPorcentaje] = useState(10);
  const [nuevoIncMeta, setNuevoIncMeta] = useState(15);
  const [nuevoIncDestinatario, setNuevoIncDestinatario] = useState('Todos los Clientes');

  const urlWhatsapp = `https://wa.me/${devConfig?.whatsappSoporte || '573001234567'}?text=${encodeURIComponent(devConfig?.mensajeRenovacion || 'Hola Elkin, deseo renovar mi membresía mensual.')}`;

  if (licenciaVencida) {
    return (
      <div style={{ backgroundColor: '#0f172a', border: '1px solid #f43f5e', borderRadius: '16px', padding: '24px', textAlign: 'center', maxWidth: '520px', margin: '40px auto' }}>
        <AlertTriangle style={{ width: '48px', height: '48px', color: '#f43f5e', margin: '0 auto 12px auto' }} />
        <h3 style={{ color: '#f43f5e', margin: '0 0 8px 0', fontSize: '18px' }}>Suscripción Mensual Pausada</h3>
        <p style={{ color: '#cbd5e1', fontSize: '12px', margin: '0 0 16px 0' }}>Funciones administrativas bloqueadas por caducidad de licencia.</p>
        <a href={urlWhatsapp} target="_blank" rel="noopener noreferrer" style={{ backgroundColor: '#059669', color: '#fff', textDecoration: 'none', padding: '12px 20px', borderRadius: '8px', fontSize: '13px', fontWeight: 'bold', display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
          <MessageCircle style={{ width: '18px', height: '18px' }} /> Renovar por WhatsApp
        </a>
        <SubscriptionRenewalPanel
          targetId={tenantActivo?.id}
          targetKind="tenant"
          developerConfig={platformDeveloperConfig}
          onRedeem={onRedeemSubscription}
          subscriptionExpiresAt={tenantActivo?.subscription_expires_at}
          currentTime={currentTime}
          visible
          showDeveloperAccount={showDeveloperAccount}
        />
      </div>
    );
  }

  const handleGuardarNombreBarberia = async (e) => {
    e.preventDefault();
    if (!nombreNegocioInput.trim()) return;

    if (supabaseConfigured) {
      try {
        await requestStaffApi('/api/tenants/update', {
          method: 'PATCH',
          body: JSON.stringify({ id: tenantActivo.id, name: nombreNegocioInput.trim() })
        });
      } catch (error) {
        alert(error.message);
        return;
      }
    }

    const nombreAnteriorActual = tenantActivo.nombreBarberia;
    setTenants(actuales => actuales.map(t => t.id === tenantActivo.id ? {
      ...t,
      nombreAnterior: nombreAnteriorActual,
      nombreBarberia: nombreNegocioInput.trim()
    } : t));
    alert(`¡Nombre de la barbería actualizado exitosamente a "${nombreNegocioInput.trim()}"!`);
  };

  const guardarCierres = async (cierres) => {
    try {
      await setBookingBlackouts(cierres);
    } catch (error) {
      alert(error.message || 'No se pudieron guardar los cierres de agenda.');
      throw error;
    }
  };

  const agregarCierreAgenda = async (e) => {
    e.preventDefault();
    const nuevoCierre = { date: blackoutDate, shift: blackoutShift };
    if (bookingBlackouts.some(item => item.date === nuevoCierre.date && item.shift === nuevoCierre.shift)) return;
    try {
      await guardarCierres([...bookingBlackouts, nuevoCierre]);
    } catch (error) {
      return;
    }
  };

  const eliminarCierreAgenda = (cierre) => {
    guardarCierres(bookingBlackouts.filter(item => (
      item.date !== cierre.date || item.shift !== cierre.shift
    ))).catch(() => {});
  };

  const handleTogglePausarSede = () => {
    const today = fechaLocalIso();
    const cierreDia = { date: today, shift: 'Día completo' };
    const cierres = agendaPausadaSede
      ? bookingBlackouts.filter(item => item.date !== today || item.shift !== 'Día completo')
      : [...bookingBlackouts, cierreDia];
    guardarCierres(cierres)
      .then(() => alert(agendaPausadaSede ? 'Sede activada para hoy.' : 'Sede bloqueada para citas durante todo el día de hoy.'))
      .catch(() => {});
  };

  const toggleBarberLock = async (barberId, nombreBarbero) => {
    const barber = barberos.find(b => b.id === barberId);
    if (!barber) return;
    if (cicloDePagoVencido(barber, currentTime)) {
      alert('La suscripción venció. El desarrollador debe asignar un nuevo plan.');
      return;
    }
    const accessBlocked = !barberoAccesoAnulado(barber);
    if (!accessBlocked && contarBarberosActivos(barberId) >= maxBarbersForTenant) {
      await rechazarPorCupo(barberId, nombreBarbero);
      return;
    }
    try {
      let updatedEntity;
      if (supabaseConfigured) {
        const result = await requestStaffApi('/api/staff/update', {
          method: 'PATCH',
          body: JSON.stringify({ entityId: barberId, accessBlocked })
        });
        updatedEntity = result.entity;
      }
      const savedAccessBlocked = updatedEntity ? Boolean(updatedEntity.access_blocked) : accessBlocked;
      setBarberos(current => current.map(b => b.id === barberId ? {
        ...b,
        accessBlocked: savedAccessBlocked,
        active: updatedEntity?.active ?? !savedAccessBlocked,
        pausado: updatedEntity ? !updatedEntity.active : (savedAccessBlocked ? b.pausado : false),
        expiresAt: updatedEntity?.expires_at || b.expiresAt,
        isIndefinite: updatedEntity?.is_indefinite ?? b.isIndefinite,
        isLocked: savedAccessBlocked || cicloDePagoVencido({
          expiresAt: updatedEntity?.expires_at || b.expiresAt,
          isIndefinite: updatedEntity?.is_indefinite ?? b.isIndefinite
        }, currentTime)
      } : b));
      alert(savedAccessBlocked
        ? `Acceso bloqueado para ${nombreBarbero}. Solo podrás activarlo desde este panel.`
        : `Acceso activado para ${nombreBarbero}.`);
    } catch (error) {
      alert(error.message || 'No se pudo cambiar el bloqueo del barbero.');
    }
  };

  const handleToggleAdminAsBarber = async (enabled) => {
    if (!tenantActivo?.id || adminBarberSaving) return;
    setAdminBarberSaving(true);
    setAdminBarberError('');
    try {
      let entity = null;
      if (supabaseConfigured) {
        const result = await requestStaffApi('/api/tenants/update', {
          method: 'PATCH',
          body: JSON.stringify({ id: tenantActivo.id, adminAsBarber: enabled })
        });
        entity = result.adminBarber;
        if (enabled && !entity?.id) {
          throw new Error('No se pudo crear el perfil de barbero del administrador.');
        }
      }

      const currentAdminBarber = barberos.find(barber => (
        barber.esBarberoAdministrador && barber.sedeId === tenantActivo.id
      ));
      const entityId = entity?.id || currentAdminBarber?.id || `admin-${tenantActivo.id}`;
      const updatedAdminBarber = {
        ...currentAdminBarber,
        id: entityId,
        entityId,
        profile_id: usuario?.id,
        profileUsername: usuario?.username || usuario?.nombre,
        username: usuario?.username || usuario?.nombre || 'Administrador',
        nombre: entity?.name || currentAdminBarber?.nombre || usuario?.nombre || 'Administrador',
        propietario: entity?.name || currentAdminBarber?.propietario || usuario?.nombre || 'Administrador',
        nombreBarberia: entity?.name || currentAdminBarber?.nombreBarberia || usuario?.nombre || 'Administrador',
        especialidad: 'Administrador · Barbero',
        estado: 'Activo',
        active: entity?.active ?? enabled,
        pausado: !(entity?.active ?? enabled),
        accessBlocked: Boolean(entity?.access_blocked),
        accessDisabled: false,
        authUserId: entity?.user_id || usuario?.id,
        sedeId: tenantActivo.id,
        billingCycleDays: Number(entity?.billing_cycle_days) || 30,
        billingCycleStartedAt: entity?.billing_cycle_started_at || new Date().toISOString(),
        esBarberoAdministrador: true,
        isLocked: Boolean(entity?.access_blocked)
      };
      setBarberos(current => {
        const existing = current.find(barber => (
          barber.esBarberoAdministrador && barber.sedeId === tenantActivo.id
        ));
        return existing
          ? current.map(barber => barber.id === existing.id ? updatedAdminBarber : barber)
          : [...current, updatedAdminBarber];
      });
    } catch (error) {
      setAdminBarberError(error.message || 'No se pudo actualizar la disponibilidad del administrador como barbero.');
    } finally {
      setAdminBarberSaving(false);
    }
  };

  const handleEliminarBarberoDefinitivo = async (barberId, nombreBarbero) => {
    if (window.confirm(`¿Desea desactivar la cuenta de ${nombreBarbero}? Se conservará el historial de sus citas.`)) {
      if (supabaseConfigured) {
        try {
          await requestStaffApi('/api/staff/remove', {
            method: 'POST',
            body: JSON.stringify({ entityId: barberId })
          });
        } catch (error) {
          alert(error.message || 'No se pudo desactivar la cuenta del barbero.');
          return;
        }
      }
      try {
        await registrarAuditoriaFrontend({
          tenantId: tenantActivo.id,
          actor: usuario,
          actionType: 'barber_deleted',
          details: { target_id: barberId, target_name: nombreBarbero, tenant_id: tenantActivo.id }
        });
      } catch (error) {
        setOutsideHoursError(`La cuenta se desactivó, pero no se pudo registrar la baja en auditoría: ${error.message}`);
      }
      setBarberos(current => current.filter(b => b.id !== barberId));
      alert(`Cuenta de ${nombreBarbero} desactivada. El historial de citas se conservó.`);
    }
  };

  const handleEliminarCitaAdmin = (id) => {
    if (window.confirm('¿Desea anular o eliminar definitivamente esta cita de la sede?')) {
      onEliminarCita(id).catch(error => alert(error.message || 'No se pudo eliminar la cita.'));
    }
  };

  const handleRegisterAdminService = async (event) => {
    event.preventDefault();
    const price = Number(adminServicePrice);
    if (!adminQuickTurnEnabled) {
      setAdminBarberError('La opción de turno rápido está deshabilitada para esta sede.');
      return;
    }
    if (!adminAsBarberEnabled || !adminBarber?.id || !adminServiceName.trim()
      || !Number.isFinite(price) || price < 0
    ) {
      setAdminBarberError('Selecciona un servicio y un precio válido antes de registrar la atención.');
      return;
    }

    const appointmentId = `c${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const appointment = {
      id: appointmentId,
      cliente: adminPaymentMethod === 'transferencia'
        ? 'Cliente (Pago por Transferencia)'
        : 'Cliente Presencial (Efectivo)',
      tipoCobro: 'sin_cita',
      barbero: adminBarber.nombre,
      servicio: adminServiceName.trim(),
      fecha: fechaLocalIso(new Date(currentTime)),
      hora: new Date(currentTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      precio: price,
      estado: 'confirmada',
      metodoPago: adminPaymentMethod,
      establecimientoId: tenantActivo.id,
      registradoEnApp: true,
      motivoCancelacion: null
    };

    setAdminServiceSaving(true);
    setAdminBarberError('');
    try {
      await onCrearCita(appointment, adminBarber.id);
      await onActualizarCita(appointmentId, { estado: 'completada', registradoEnApp: true });
    } catch (error) {
      setAdminBarberError(error.message || 'No se pudo registrar el servicio del administrador.');
    } finally {
      setAdminServiceSaving(false);
    }
  };

  const handleActualizarCredencialesAdmin = (e) => {
    e.preventDefault();
    if (!nuevoUserAdmin.trim() || !nuevoPassAdmin.trim()) return;

    const actualizados = tenants.map(t => t.id === tenantActivo.id ? {
      ...t,
      usernameAdmin: nuevoUserAdmin.trim().toLowerCase(),
      passwordAdmin: nuevoPassAdmin.trim(),
      dueno: nuevoNombreAdmin.trim() || t.dueno
    } : t);
    setTenants(actualizados);

    setCredencialesAdmin({
      username: nuevoUserAdmin.trim().toLowerCase(),
      password: nuevoPassAdmin.trim(),
      nombre: nuevoNombreAdmin.trim() || 'Administrador'
    });
    alert('Credenciales de administrador actualizadas con éxito.');
  };

  const handleCambiarClaveAdmin = async (e) => {
    e.preventDefault();
    if (nuevaClaveAdmin.length < 8) {
      alert('La nueva contraseña debe tener al menos 8 caracteres.');
      return;
    }
    if (nuevaClaveAdmin !== confirmarClaveAdmin) {
      alert('Las contraseñas no coinciden.');
      return;
    }

    try {
      const { error } = await supabase.auth.updateUser({ password: nuevaClaveAdmin });
      if (error) throw error;
    } catch (error) {
      alert(error.message || 'No se pudo cambiar la contraseña del administrador.');
      return;
    }
    try {
      const result = await requestStaffApi('/api/staff/credentials', {
        method: 'PATCH',
        body: JSON.stringify({ action: 'password-updated' })
      });
      setTenants(current => current.map(item => item.id === tenantActivo.id
        ? { ...item, passwordChangedAt: result.passwordChangedAt }
        : item));
    } catch (error) {
      alert(`La contraseña cambió, pero no se pudo registrar la fecha del cambio: ${error.message}`);
      return;
    }

    setNuevaClaveAdmin('');
    setConfirmarClaveAdmin('');
    alert('La contraseña del administrador se actualizó correctamente.');
  };

  const handleReasignarCitaSubmit = (e) => {
    e.preventDefault();
    if (!citaAReasignar) return;
    const barber = barberos.find(b => b.nombre === nuevoBarberoDestino && b.sedeId === tenantActivo.id);
    if (supabaseConfigured && !barber) {
      alert('No se pudo identificar al barbero seleccionado.');
      return;
    }
    onActualizarCita(citaAReasignar.id, {
      barbero: nuevoBarberoDestino,
      bookingEntityId: barber?.entityId || barber?.id
    }).then(() => {
      setCitaAReasignar(null);
      alert(`Cita reasignada exitosamente a ${nuevoBarberoDestino}.`);
    }).catch(error => alert(error.message || 'No se pudo reasignar la cita.'));
  };

  const handleAgregarServicio = (e) => {
    e.preventDefault();
    if (!nombreServ.trim()) return;
    setServicios([...servicios, { id: 's' + Date.now(), nombre: nombreServ, precio: Number(precioServ), duracion: duracionServ }]);
    setNombreServ('');
    setPrecioServ('');
  };

  const handleEliminarServicioAdmin = (id, nombre) => {
    if (window.confirm(`¿Desea eliminar el servicio "${nombre}"?`)) {
      setServicios(servicios.filter(s => s.id !== id));
    }
  };

  const handleAgregarBarbero = async (e) => {
    e.preventDefault();
    if (!nuevoNombreBarbero.trim() || !nuevoUsernameBarbero.trim()) return;
    if (contarBarberosActivos() >= maxBarbersForTenant) {
      await rechazarPorCupo(null, nuevoNombreBarbero.trim());
      return;
    }
    const subscriptionDays = Number(newBarberPlan.days);
    if (isDeveloperView && newBarberPlan.kind !== 'indefinite'
      && (!Number.isInteger(subscriptionDays) || subscriptionDays < 1 || subscriptionDays > 3650)
    ) {
      alert('Ingresa una cantidad válida de días (1–3650).');
      return;
    }

    let entityId = `barbero-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    let createdAuthUserId = null;
    let reactivated = false;
    const createdAt = new Date();
    const isIndefinite = isDeveloperView && newBarberPlan.kind === 'indefinite';
    const expiresAt = isIndefinite
      ? null
      : new Date(createdAt.getTime() + (isDeveloperView ? subscriptionDays : 30) * DAY_MS).toISOString();
    if (supabaseConfigured) {
      try {
        const result = await requestStaffApi('/api/staff/create', {
          method: 'POST',
          body: JSON.stringify({
            role: 'barber',
            email: nuevoEmailBarbero.trim(),
            password: nuevaClaveBarbero,
            username: nuevoUsernameBarbero.trim(),
            displayName: nuevoNombreBarbero.trim(),
            tenantId: tenantActivo.id,
            entityId,
            ...(isDeveloperView ? {
              subscriptionDays: isIndefinite ? null : subscriptionDays,
              isIndefinite
            } : {})
          })
        });
        entityId = result.entityId || entityId;
        createdAuthUserId = result.userId || null;
        reactivated = result.reactivated === true;
      } catch (error) {
        alert(error.message);
        return;
      }
    }

    try {
      await registrarAuditoriaFrontend({
        tenantId: tenantActivo.id,
        actor: usuario,
        actionType: 'barber_created',
        details: {
          target_id: entityId,
          target_name: nuevoNombreBarbero.trim(),
          tenant_id: tenantActivo.id,
          reactivated
        }
      });
    } catch (error) {
      setOutsideHoursError(`El barbero se creó, pero no se pudo registrar el alta en auditoría: ${error.message}`);
    }

    const newBarber = {
      id: entityId,
      entityId,
      authUserId: createdAuthUserId,
      username: nuevoUsernameBarbero.toLowerCase().trim(),
      nombre: nuevoNombreBarbero.trim(),
      especialidad: especialidad || 'Barbero Profesional', 
      estado: 'Activo',
      active: true,
      claveAcceso: supabaseConfigured ? '' : nuevaClaveBarbero || 'barbero123',
      pausado: false,
      mensajePausa: 'Barbero no disponible hoy.',
      billingCycleDays: 30,
      billingCycleStartedAt: createdAt.toISOString(),
      expiresAt,
      subscription_expires_at: expiresAt,
      auto_expiration_exempt: false,
      autoSubscriptionLocked: false,
      isIndefinite,
      accessDisabled: false,
      passwordChangedAt: createdAt.toISOString(),
      lastActiveAt: null,
      accessBlocked: false,
      isLocked: false,
      sedeId: tenantActivo.id
    };
    setBarberos(current => {
      if (current.some(barber => barber.id === entityId)) {
        return current.map(barber => barber.id === entityId ? newBarber : barber);
      }
      return [...current, newBarber];
    });
    setNuevoNombreBarbero('');
    setNuevoUsernameBarbero('');
    setNuevaClaveBarbero('');
    setNuevoEmailBarbero('');
    setEspecialidad('');
    setNewBarberPlan(defaultSubscriptionPlan());
    alert(supabaseConfigured
      ? reactivated
        ? 'Perfil de barbero reactivado. El barbero debe ingresar con la contraseña que ya tenía en Supabase.'
        : '¡Barbero creado! Ya puede ingresar con su correo y contraseña de Supabase.'
      : '¡Barbero creado y vinculado a esta sede exitosamente!');
  };

  const handleAgregarProducto = (e) => {
    e.preventDefault();
    if (!nombreProd.trim()) return;
    setProductos([...productos, { id: 'p' + Date.now(), nombre: nombreProd, precio: Number(precioProd), stock: Number(stockProd) }]);
    setNombreProd('');
    setPrecioProd('');
    setStockProd('');
  };

  const handleEliminarProductoAdmin = (id, nombre) => {
    if (window.confirm(`¿Desea eliminar el producto "${nombre}" del inventario?`)) {
      setProductos(productos.filter(p => p.id !== id));
    }
  };

  const handleCrearIncentivo = (e) => {
    e.preventDefault();
    if (!nuevoIncTitulo.trim()) return;

    const nuevo = {
      id: 'inc_' + Date.now(),
      titulo: nuevoIncTitulo.trim(),
      tipo: nuevoIncTipo,
      descripcion: nuevoIncDesc.trim() || 'Incentivo o bono especial activo en la plataforma.',
      activo: true,
      porcentaje: Number(nuevoIncPorcentaje),
      metaCitas: Number(nuevoIncMeta),
      destinatario: nuevoIncDestinatario
    };

    setIncentivos([...incentivos, nuevo]);
    setNuevoIncTitulo('');
    setNuevoIncDesc('');
    alert('¡Incentivo o bono creado y aplicado exitosamente!');
  };

  const handleToggleIncentivo = (id) => {
    setIncentivos(incentivos.map(i => i.id === id ? { ...i, activo: !i.activo } : i));
  };

  const handleEliminarIncentivo = (id) => {
    if (window.confirm('¿Desea eliminar este incentivo permanentemente?')) {
      setIncentivos(incentivos.filter(i => i.id !== id));
    }
  };

  const barberosDeEstaSede = barberos.filter(b => (
    b.sedeId === tenantActivo.id || (!b.sedeId && !supabaseConfigured)
  ));
  const barberEntityIds = new Set(barberosDeEstaSede.map(barber => barber.id));
  const barberNames = new Set(barberosDeEstaSede.map(barber => (barber.nombre || '').trim().toLocaleLowerCase('es')));
  const citasDeEstaSede = citas.filter(appointment => {
    const appointmentTenantId = appointment.establecimientoId || appointment.tenant_id;
    if (appointmentTenantId) return appointmentTenantId === tenantActivo.id;
    const entityId = appointment.bookingEntityId || appointment.booking_entity_id;
    if (entityId) return barberEntityIds.has(entityId);
    return !supabaseConfigured && barberNames.has((appointment.barbero || '').trim().toLocaleLowerCase('es'));
  });
  const citasAdmin = adminBarber
    ? citasDeEstaSede.filter(appointment => {
      const entityId = appointment.bookingEntityId || appointment.booking_entity_id;
      if (entityId) return entityId === adminBarber.id;
      return !supabaseConfigured
        && (appointment.barbero || '').trim().toLocaleLowerCase('es')
          === (adminBarber.nombre || '').trim().toLocaleLowerCase('es');
    })
    : [];
  const citasAdminDelDia = citasAdmin.filter(appointment => appointmentDate(appointment) === fechaLocalIso(new Date(currentTime)));
  const ventasAdminDelDia = summarizeAppointmentSales(citasAdminDelDia);
  const ventasAdminDelMes = summarizeAppointmentSales(citasAdmin.filter(appointment => (
    appointmentDate(appointment).startsWith(fechaLocalIso(new Date(currentTime)).slice(0, 7))
  )));
  const todayKey = fechaLocalIso(new Date(currentTime));
  const monthKey = todayKey.slice(0, 7);
  const citasDelDia = citasDeEstaSede.filter(appointment => appointmentDate(appointment) === todayKey);
  const citasDelMes = citasDeEstaSede.filter(appointment => appointmentDate(appointment).startsWith(monthKey));
  const ventasDiaSede = summarizeAppointmentSales(citasDelDia);
  const ventasMesSede = summarizeAppointmentSales(citasDelMes);
  const barberClosingRows = barberosDeEstaSede.map(barber => {
    const barberAppointments = citasDeEstaSede.filter(appointment => {
      const entityId = appointment.bookingEntityId || appointment.booking_entity_id;
      if (entityId) return entityId === barber.id;
      return !supabaseConfigured
        && (appointment.barbero || '').trim().toLocaleLowerCase('es') === (barber.nombre || '').trim().toLocaleLowerCase('es');
    });
    return {
      barber,
      day: summarizeAppointmentSales(barberAppointments.filter(appointment => appointmentDate(appointment) === todayKey)),
      month: summarizeAppointmentSales(barberAppointments.filter(appointment => appointmentDate(appointment).startsWith(monthKey)))
    };
  });
  const localLedgerEntries = cashLedger.tenantId === tenantActivo?.id ? cashLedger.entries : [];
  const sumLocalLedger = (type, period) => localLedgerEntries
    .filter(entry => entry.type === type && (period === 'day'
      ? entry.date === todayKey
      : String(entry.date || '').startsWith(monthKey)))
    .reduce((total, entry) => total + (Number(entry.amount) || 0), 0);
  const localIncomeToday = sumLocalLedger('income', 'day');
  const localIncomeMonth = sumLocalLedger('income', 'month');
  const localExpenseToday = sumLocalLedger('expense', 'day');
  const localExpenseMonth = sumLocalLedger('expense', 'month');
  const activeChairCount = barberosDeEstaSede.filter(barber => (
    !barber.esBarberoAdministrador
    &&
    barber.active !== false && !barber.accessDisabled && !barber.accessBlocked
  )).length;
  const barberosInactivos = barberosDeEstaSede.filter(barber => (
    !barber.esBarberoAdministrador && inactivoPorDias(barber, currentTime)
  ));
  const outsideHoursActivityEvents = outsideHoursEvents.filter(event => (
    event.action_type === 'barber_out_of_hours_activity'
  ));

  const clearOutsideHoursActivity = async () => {
    if (!tenantActivo?.id || !outsideHoursActivityEvents.length || !supabaseConfigured || !supabase) return;
    const activityCount = outsideHoursActivityEvents.length;
    const countLabel = activityCount === 1 ? 'registro' : 'registros';
    if (!window.confirm(`¿Eliminar los ${activityCount} ${countLabel} de actividad fuera de horario de esta sede?`)) return;
    setOutsideHoursClearing(true);
    setOutsideHoursError('');
    try {
      const { data, error } = await supabase
        .from('audit_logs')
        .delete()
        .eq('tenant_id', tenantActivo.id)
        .eq('action_type', 'barber_out_of_hours_activity')
        .select('id');
      if (error) throw error;
      const deletedIds = new Set((data || []).map(event => event.id));
      if (!deletedIds.size) throw new Error('No se eliminaron registros de actividad fuera de horario.');
      setOutsideHoursEvents(current => current.filter(event => !deletedIds.has(event.id)));
    } catch (error) {
      setOutsideHoursError(error.message || 'No se pudieron eliminar los registros de actividad fuera de horario.');
    } finally {
      setOutsideHoursClearing(false);
    }
  };

  const handleAddLocalCashEntry = (event) => {
    event.preventDefault();
    const amount = Number(cashEntryAmount);
    if (!tenantActivo?.id || !cashEntryDescription.trim() || !Number.isFinite(amount) || amount <= 0) {
      setCashLedgerError('Ingresa una descripción y un monto mayor que cero.');
      return;
    }
    const entry = {
      id: `shop-cash-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      type: cashEntryType,
      description: cashEntryDescription.trim(),
      amount,
      date: todayKey
    };
    setCashLedger(current => current.tenantId === tenantActivo.id
      ? { ...current, entries: [entry, ...current.entries] }
      : current);
    setCashEntryDescription('');
    setCashEntryAmount('');
    setCashLedgerError('');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', width: '100%', boxSizing: 'border-box' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(245, 158, 11, 0.2)', paddingBottom: '12px', gap: '8px' }}>
        <div>
          <h2 style={{ fontSize: '20px', fontWeight: 'bold', color: '#fbbf24', margin: 0 }}>Panel Administrativo General ({tenantActivo?.nombreBarberia})</h2>
          <p style={{ color: '#94a3b8', fontSize: '11px', margin: '2px 0 0 0' }}>Suscripción: <strong style={{ color: '#38bdf8' }}>{etiquetaSuscripcion(tenantActivo, currentTime)}</strong> | Control de ingresos y stock de productos</p>
          <CodigoBusqueda codigo={tenantActivo?.codigoPublico || tenantActivo?.id} />
          <LogoUploader nombre={tenantActivo?.nombreBarberia || 'la barbería'} logo={logo} onChange={onLogoChange} />
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <a href={urlWhatsapp} target="_blank" rel="noopener noreferrer" style={{ backgroundColor: '#059669', color: '#fff', textDecoration: 'none', padding: '6px 10px', borderRadius: '6px', fontSize: '11px', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '4px' }}>
            <MessageCircle style={{ width: '14px', height: '14px' }} /> WhatsApp Soporte / Renovar
          </a>
        </div>
      </div>

      {!isDeveloperView && (
        <SubscriptionRenewalPanel
          targetId={tenantActivo?.id}
          targetKind="tenant"
          developerConfig={platformDeveloperConfig}
          onRedeem={onRedeemSubscription}
          subscriptionExpiresAt={tenantActivo?.subscription_expires_at}
          currentTime={currentTime}
          visible
        />
      )}
      {showPlanInfo && (
        <MembershipInfoCard
          planName={membershipPlanName}
          priceCop={membershipPriceCop}
          expiresAt={membershipExpiresAt}
          maxBarbers={membershipMaxBarbers}
          supportUrl={urlWhatsapp}
        />
      )}

      <SaasModuleAccess modules={tenantModules} moduleKey="adminAsBarber" label="Autogestión del administrador">
      <section aria-label="Atención del administrador" style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.35)', borderRadius: '9px', padding: '10px 12px' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#f8fafc', fontSize: '11px', fontWeight: 'bold', cursor: adminBarberSaving ? 'wait' : 'pointer' }}>
          <input
            type="checkbox"
            checked={adminAsBarberEnabled}
            disabled={adminBarberSaving}
            onChange={event => handleToggleAdminAsBarber(event.target.checked)}
            style={{ accentColor: '#f59e0b' }}
          />
          También atiendo clientes (aparecer como barbero)
          {adminBarberSaving && <span style={{ color: '#94a3b8', fontWeight: 'normal' }}>Guardando…</span>}
        </label>
        <p style={{ margin: '5px 0 0 24px', color: '#94a3b8', fontSize: '10px' }}>
          Al activarlo, el administrador aparecerá en las reservas de la sede y podrá gestionar sus citas y producción aquí.
        </p>
        {adminBarberError && <p role="alert" style={{ margin: '7px 0 0', color: '#fca5a5', fontSize: '10px' }}>{adminBarberError}</p>}
      </section>
      </SaasModuleAccess>
      {getSaasModuleState(tenantModules, 'quickTurn') === 'locked'
        && <SaasModuleAccess modules={tenantModules} moduleKey="quickTurn" label="Turno rápido / cobro sin cita" />}
      {getSaasModuleState(tenantModules, 'barberQuickTurns') === 'locked'
        && <SaasModuleAccess modules={tenantModules} moduleKey="barberQuickTurns" label="Motiladas como barbero" />}

      {barberosInactivos.length > 0 && (
        <div role="status" style={{ backgroundColor: '#451a03', border: '1px solid #f59e0b', color: '#fde68a', borderRadius: '8px', padding: '10px', fontSize: '11px' }}>
          Sin actividad por 30 días o más: {barberosInactivos.map(barber => barber.nombre).join(', ')}.
        </div>
      )}
      <SaasModuleAccess modules={tenantModules} moduleKey="outOfHoursActivity" label="Actividad de barberos fuera de horario">
        {outsideHoursActivityEvents.length > 0 && <section aria-label="Alertas de actividad fuera de horario" style={{ backgroundColor: '#0f172a', border: '1px solid #334155', borderRadius: '7px', padding: '5px 8px', maxWidth: '520px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
            <h3 style={{ margin: 0, color: '#94a3b8', fontSize: '10px', fontWeight: '600' }}>
              Actividad fuera de horario ({outsideHoursActivityEvents.length})
            </h3>
            <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
              <button
                type="button"
                aria-expanded={outsideHoursExpanded}
                aria-controls="outside-hours-event-list"
                onClick={() => setOutsideHoursExpanded(expanded => !expanded)}
                style={{ background: 'transparent', border: 0, color: '#94a3b8', padding: '3px 5px', cursor: 'pointer', fontSize: '10px' }}
              >
                {outsideHoursExpanded ? 'Ocultar' : 'Ver'}
              </button>
              <button
                type="button"
                aria-label="Limpiar actividad fuera de horario"
                onClick={clearOutsideHoursActivity}
                disabled={outsideHoursClearing}
                style={{ background: 'transparent', border: 0, color: '#fca5a5', padding: '3px 5px', cursor: outsideHoursClearing ? 'wait' : 'pointer', fontSize: '10px' }}
              >
                {outsideHoursClearing ? 'Limpiando…' : 'Limpiar'}
              </button>
            </div>
          </div>
          <div id="outside-hours-event-list" hidden={!outsideHoursExpanded} style={{ marginTop: '5px' }}>
            {outsideHoursExpanded && outsideHoursActivityEvents.map(event => {
              const details = typeof event.details_before_after === 'string'
                ? (() => { try { return JSON.parse(event.details_before_after); } catch { return {}; } })()
                : (event.details_before_after || {});
              return (
                <p key={event.id} style={{ margin: '4px 0', color: '#94a3b8', fontSize: '10px' }}>
                  {details.target_name || event.actor_name || 'Un barbero'} registró actividad {event.created_at ? `el ${new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(event.created_at))}` : 'fuera del horario habitual'}.
                </p>
              );
            })}
          </div>
        </section>}
      </SaasModuleAccess>
      {outsideHoursError && <p role="alert" style={{ margin: 0, backgroundColor: '#7f1d1d', color: '#fecaca', borderRadius: '6px', padding: '8px', fontSize: '11px' }}>{outsideHoursError}</p>}

      <div style={{ backgroundColor: '#0f172a', padding: '6px', borderRadius: '8px', border: '1px solid rgba(245, 158, 11, 0.3)', display: 'flex', gap: '6px', overflowX: 'auto', width: '100%', boxSizing: 'border-box' }}>
        <button type="button" onClick={() => setTab('resumen')} style={{ padding: '8px 12px', background: tab === 'resumen' ? '#f59e0b' : 'transparent', color: tab === 'resumen' ? '#020617' : '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '11px', fontWeight: 'bold', whiteSpace: 'nowrap' }}>Resumen & Ingresos</button>
        {getSaasModuleState(tenantModules, 'barberIncentives') !== 'hidden' && <button type="button" onClick={() => setTab('incentivos')} style={{ padding: '8px 12px', background: tab === 'incentivos' ? '#f59e0b' : 'transparent', color: tab === 'incentivos' ? '#020617' : '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '11px', fontWeight: 'bold', whiteSpace: 'nowrap' }}>🎁 Incentivos</button>}
        <button type="button" onClick={() => setTab('barberos')} style={{ padding: '8px 12px', background: tab === 'barberos' ? '#f59e0b' : 'transparent', color: tab === 'barberos' ? '#020617' : '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '11px', fontWeight: 'bold', whiteSpace: 'nowrap' }}>Barberos & Sillas</button>
        {adminAsBarberEnabled && <button type="button" onClick={() => setTab('mis_motiladas')} style={{ padding: '8px 12px', background: tab === 'mis_motiladas' ? '#f59e0b' : 'transparent', color: tab === 'mis_motiladas' ? '#020617' : '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '11px', fontWeight: 'bold', whiteSpace: 'nowrap' }}>Mis Motiladas</button>}
        {getSaasModuleState(tenantModules, 'servicePricing') !== 'hidden' && <button type="button" onClick={() => setTab('servicios')} style={{ padding: '8px 12px', background: tab === 'servicios' ? '#f59e0b' : 'transparent', color: tab === 'servicios' ? '#020617' : '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '11px', fontWeight: 'bold', whiteSpace: 'nowrap' }}>Servicios & Precios</button>}
        {getSaasModuleState(tenantModules, 'inventory') !== 'hidden' && <button type="button" onClick={() => setTab('productos')} style={{ padding: '8px 12px', background: tab === 'productos' ? '#f59e0b' : 'transparent', color: tab === 'productos' ? '#020617' : '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '11px', fontWeight: 'bold', whiteSpace: 'nowrap' }}>Inventario</button>}
        {getSaasModuleState(tenantModules, 'scheduleSettings') !== 'hidden' && <button type="button" onClick={() => setTab('config_admin')} style={{ padding: '8px 12px', background: tab === 'config_admin' ? '#f59e0b' : 'transparent', color: tab === 'config_admin' ? '#020617' : '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '11px', fontWeight: 'bold', whiteSpace: 'nowrap' }}>Ajustes & Tiempos</button>}
        {!isBasicMode && <button type="button" onClick={() => setTab('guide')} style={{ padding: '8px 12px', background: tab === 'guide' ? '#f59e0b' : 'transparent', color: tab === 'guide' ? '#020617' : '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '11px', fontWeight: 'bold', whiteSpace: 'nowrap' }}>Guía de uso</button>}
      </div>

      {tab === 'resumen' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {isBasicMode ? (
            <>
              {getSaasModuleState(tenantModules, 'dailyClosing') === 'locked' && <SaasModuleAccess modules={tenantModules} moduleKey="dailyClosing" label="Cierre y liquidación del día" />}
              {getSaasModuleState(tenantModules, 'localCash') === 'locked' && <SaasModuleAccess modules={tenantModules} moduleKey="localCash" label="Caja local" />}
              <section aria-label="Resumen básico de agenda" style={{ backgroundColor: '#0f172a', border: '1px solid #334155', padding: '12px', borderRadius: '10px' }}>
                <strong style={{ color: '#cbd5e1', fontSize: '11px' }}>Citas de hoy: {citasDelDia.length}</strong>
              </section>
            </>
          ) : (
            <>
              <SaasModuleAccess modules={tenantModules} moduleKey="dailyClosing" label="Cierre y liquidación del día">
              <section aria-label="Resumen financiero de la sede" style={{ backgroundColor: '#0f172a', border: '1px solid #059669', padding: '14px', borderRadius: '10px' }}>
                <h3 style={{ margin: '0 0 8px', color: '#34d399', fontSize: '13px' }}>Ingresos de citas y cobros rápidos</h3>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '10px', color: '#cbd5e1', fontSize: '11px' }}>
                  <div>Hoy: citas ${(ventasDiaSede.scheduledIncome).toLocaleString('es-CO')} · rápidos ${(ventasDiaSede.quickIncome).toLocaleString('es-CO')} · producido <strong style={{ color: '#34d399' }}>${ventasDiaSede.totalProduced.toLocaleString('es-CO')}</strong></div>
                  <div>Mes: citas ${(ventasMesSede.scheduledIncome).toLocaleString('es-CO')} · rápidos ${(ventasMesSede.quickIncome).toLocaleString('es-CO')} · producido <strong style={{ color: '#34d399' }}>${ventasMesSede.totalProduced.toLocaleString('es-CO')}</strong></div>
                  <div>Puestos ocupados: <strong>{activeChairCount}</strong> activos de {barberosDeEstaSede.filter(barber => !barber.esBarberoAdministrador).length} perfiles vinculados.</div>
                </div>
              </section>

              <section aria-label="Cierre diario y mensual por barbero" style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.3)', padding: '14px', borderRadius: '10px' }}>
                <h3 style={{ margin: '0 0 4px', color: '#fbbf24', fontSize: '13px' }}>Cierre y liquidación del día y del mes</h3>
                <p style={{ margin: '0 0 10px', color: '#94a3b8', fontSize: '9px' }}>Solo se cuenta como producido un cobro completado; las anulaciones e inasistencias no suman ingresos. Los registros disponibles se limitan a esta sede.</p>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '8px' }}>
                  {barberClosingRows.map(({ barber, day, month }) => (
                    <article key={barber.id} style={{ backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '8px', padding: '10px' }}>
                      <strong style={{ color: '#fff', fontSize: '11px' }}>{barber.nombre}{barber.esBarberoAdministrador ? ' (Administrador)' : ''}</strong>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginTop: '7px', color: '#cbd5e1', fontSize: '9px' }}>
                        <div>
                          <strong style={{ color: '#fbbf24' }}>Hoy</strong>
                          <p style={{ margin: '3px 0' }}>Con cita: ${day.scheduledIncome.toLocaleString('es-CO')}</p>
                          <p style={{ margin: '3px 0' }}>Sin cita: ${day.quickIncome.toLocaleString('es-CO')}</p>
                          <p style={{ margin: '3px 0' }}>Anuladas: {day.cancellations} · Inasistencias: {day.noShows}</p>
                          <strong style={{ color: '#34d399' }}>Producido: ${day.totalProduced.toLocaleString('es-CO')}</strong>
                        </div>
                        <div>
                          <strong style={{ color: '#fbbf24' }}>Mes</strong>
                          <p style={{ margin: '3px 0' }}>Con cita: ${month.scheduledIncome.toLocaleString('es-CO')}</p>
                          <p style={{ margin: '3px 0' }}>Sin cita: ${month.quickIncome.toLocaleString('es-CO')}</p>
                          <p style={{ margin: '3px 0' }}>Anuladas: {month.cancellations} · Inasistencias: {month.noShows}</p>
                          <strong style={{ color: '#34d399' }}>Producido: ${month.totalProduced.toLocaleString('es-CO')}</strong>
                        </div>
                      </div>
                    </article>
                  ))}
                  {!barberClosingRows.length && <p style={{ color: '#94a3b8', fontSize: '10px' }}>No hay perfiles de barbero vinculados a esta sede.</p>}
                </div>
              </section>
              </SaasModuleAccess>

              <SaasModuleAccess modules={tenantModules} moduleKey="localCash" label="Caja local">
              <section aria-label="Ingresos y egresos del local" style={{ backgroundColor: '#0f172a', border: '1px solid #3b82f6', padding: '14px', borderRadius: '10px' }}>
                <h3 style={{ margin: '0 0 4px', color: '#93c5fd', fontSize: '13px' }}>Caja del local: otros ingresos y egresos</h3>
                <p style={{ margin: '0 0 10px', color: '#94a3b8', fontSize: '9px' }}>Los cobros de servicios se calculan desde las citas completadas. Estos movimientos adicionales se guardan solo en este navegador y separados por sede.</p>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '8px', marginBottom: '10px', color: '#cbd5e1', fontSize: '10px' }}>
                  <span>Otros ingresos hoy: <strong style={{ color: '#34d399' }}>${localIncomeToday.toLocaleString('es-CO')}</strong> · mes: ${localIncomeMonth.toLocaleString('es-CO')}</span>
                  <span>Egresos hoy: <strong style={{ color: '#fca5a5' }}>${localExpenseToday.toLocaleString('es-CO')}</strong> · mes: ${localExpenseMonth.toLocaleString('es-CO')}</span>
                  <span>Balance local del mes (servicios + otros ingresos − egresos): <strong style={{ color: '#34d399' }}>${(ventasMesSede.totalProduced + localIncomeMonth - localExpenseMonth).toLocaleString('es-CO')}</strong></span>
                </div>
                <form onSubmit={handleAddLocalCashEntry} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '7px' }}>
                  <select aria-label="Tipo de movimiento de caja local" value={cashEntryType} onChange={event => setCashEntryType(event.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '10px' }}>
                    <option value="income">Otro ingreso</option><option value="expense">Egreso del local</option>
                  </select>
                  <input aria-label="Descripción del movimiento de caja local" value={cashEntryDescription} onChange={event => setCashEntryDescription(event.target.value)} placeholder="Descripción" required style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '10px' }} />
                  <input aria-label="Monto del movimiento de caja local" type="number" min="1" value={cashEntryAmount} onChange={event => setCashEntryAmount(event.target.value)} placeholder="Monto COP" required style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px', fontSize: '10px' }} />
                  <button type="submit" style={{ backgroundColor: '#2563eb', color: '#fff', border: 0, borderRadius: '5px', padding: '7px', fontSize: '10px', fontWeight: 'bold', cursor: 'pointer' }}>Registrar movimiento</button>
                </form>
                {cashLedgerError && <p role="alert" style={{ color: '#fca5a5', fontSize: '10px', margin: '8px 0 0' }}>{cashLedgerError}</p>}
                {localLedgerEntries.length > 0 && (
                  <div style={{ display: 'grid', gap: '5px', marginTop: '10px' }}>
                    {localLedgerEntries.slice(0, 8).map(entry => (
                      <div key={entry.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', color: '#cbd5e1', fontSize: '9px', borderTop: '1px solid #1e293b', paddingTop: '5px' }}>
                        <span>{entry.date} · {entry.type === 'income' ? 'Ingreso' : 'Egreso'} · {entry.description}</span>
                        <strong style={{ color: entry.type === 'income' ? '#34d399' : '#fca5a5' }}>${Number(entry.amount).toLocaleString('es-CO')}</strong>
                      </div>
                    ))}
                  </div>
                )}
              </section>
              </SaasModuleAccess>
            </>
          )}

          <div style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.3)', borderRadius: '10px', padding: '14px', overflowX: 'auto' }}>
            <h4 style={{ margin: '0 0 10px 0', color: '#fbbf24', fontSize: '13px' }}>{isBasicMode ? 'Citas esenciales de hoy' : 'Agenda de la sede · citas y anulaciones'}</h4>
            <table style={{ width: '100%', textAlign: 'left', fontSize: '11px', color: '#cbd5e1' }}>
              <thead>
                <tr style={{ color: '#fbbf24', borderBottom: '1px solid #334155' }}>
                  <th style={{ padding: '6px' }}>Cliente</th>
                  <th style={{ padding: '6px' }}>Barbero Asignado</th>
                  <th style={{ padding: '6px' }}>Servicio</th>
                  <th style={{ padding: '6px' }}>Estado</th>
                  {getSaasModuleState(tenantModules, 'dailyClosing') === 'active' && <th style={{ padding: '6px' }}>Historial reciente</th>}
                  {getSaasModuleState(tenantModules, 'dailyClosing') === 'active' && <th style={{ padding: '6px' }}>Pago</th>}
                  <th style={{ padding: '6px', textAlign: 'right' }}>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {(isBasicMode ? citasDelDia : citasDeEstaSede).map(c => {
                  const history = summarizeRecentClientHistory(citasDeEstaSede, c.cliente);
                  return (
                  <tr key={c.id} style={{ borderBottom: '1px solid #1e293b' }}>
                    <td style={{ padding: '6px', fontWeight: 'bold', color: '#fff' }}>{c.cliente}</td>
                    <td style={{ padding: '6px', color: '#fbbf24' }}>{c.barbero}</td>
                    <td style={{ padding: '6px' }}>{c.servicio}</td>
                    <td style={{ padding: '6px' }}><span style={{ color: c.estado === 'cancelada' ? '#fca5a5' : c.estado === 'completada' ? '#34d399' : '#fbbf24', fontWeight: 'bold' }}>{c.estado}</span></td>
                    {getSaasModuleState(tenantModules, 'dailyClosing') === 'active' && <td style={{ padding: '6px', fontSize: '9px' }}>{history ? `${history.completed} completadas · ${history.cancelled} anuladas` : 'Sin historial nominativo'}</td>}
                    {getSaasModuleState(tenantModules, 'dailyClosing') === 'active' && <td style={{ padding: '6px' }}>${(c.precio || 0).toLocaleString()} ({c.metodoPago || 'efectivo'})</td>}
                    <td style={{ padding: '6px', textAlign: 'right', display: 'flex', gap: '4px', justifyContent: 'flex-end' }}>
                      {c.estado !== 'completada' && c.estado !== 'cancelada' && (
                        <button type="button" onClick={() => setCitaAReasignar(c)} style={{ padding: '4px 8px', backgroundColor: '#3b82f6', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>
                          🔄 Reasignar
                        </button>
                      )}
                      <button type="button" onClick={() => handleEliminarCitaAdmin(c.id)} style={{ padding: '4px 8px', backgroundColor: '#450a0a', color: '#f87171', border: '1px solid #ef4444', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>
                        Anular / Eliminar
                      </button>
                    </td>
                  </tr>
                  );
                })}
                {(isBasicMode ? citasDelDia : citasDeEstaSede).length === 0 && (
                  <tr><td colSpan={getSaasModuleState(tenantModules, 'dailyClosing') === 'active' ? 7 : 5} style={{ padding: '12px', color: '#94a3b8', textAlign: 'center' }}>No hay citas para mostrar.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'mis_motiladas' && adminAsBarberEnabled && (
        <section aria-label="Mis Motiladas" style={{ display: 'grid', gap: '12px' }}>
          <div style={{ backgroundColor: '#0f172a', border: '1px solid #059669', borderRadius: '10px', padding: '12px' }}>
            <h3 style={{ margin: '0 0 8px', color: '#34d399', fontSize: '13px' }}>Mi producción</h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px', color: '#cbd5e1', fontSize: '11px' }}>
              <span>Hoy: {citasAdminDelDia.length} atenciones · <strong style={{ color: '#34d399' }}>${ventasAdminDelDia.totalProduced.toLocaleString('es-CO')}</strong></span>
              <span>Este mes: {citasAdmin.filter(appointment => appointmentDate(appointment).startsWith(monthKey)).length} atenciones · <strong style={{ color: '#34d399' }}>${ventasAdminDelMes.totalProduced.toLocaleString('es-CO')}</strong></span>
            </div>
          </div>

          {adminQuickTurnEnabled && (
            <div style={{ display: 'grid', justifyItems: 'start', gap: '8px' }}>
              <button type="button" aria-expanded={adminQuickTurnExpanded} onClick={() => setAdminQuickTurnExpanded(expanded => !expanded)} style={{ padding: '10px 14px', fontSize: '0.88rem', fontWeight: '600', border: '1px solid rgba(212, 175, 55, 0.55)', background: '#1a1a1a', color: '#f3f4f6', borderRadius: '8px', cursor: 'pointer' }}>
                {adminQuickTurnExpanded ? 'Cerrar turno rápido' : '＋ Turno rápido / sin celular'}
              </button>
              {adminQuickTurnExpanded && (
                <form onSubmit={handleRegisterAdminService} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px', width: '100%', backgroundColor: '#0f172a', border: '1px solid #334155', borderRadius: '8px', padding: '10px', boxSizing: 'border-box' }}>
                  <h3 style={{ gridColumn: '1 / -1', margin: 0, color: '#fbbf24', fontSize: '12px' }}>Registrar servicio atendido sin cita</h3>
                  <input
                    aria-label="Servicio realizado por el administrador"
                    list="admin-barber-services"
                    value={adminServiceName}
                    onChange={event => {
                      const serviceName = event.target.value;
                      setAdminServiceName(serviceName);
                      const selectedService = servicios.find(service => service.nombre === serviceName);
                      if (selectedService) setAdminServicePrice(Number(selectedService.precio) || 0);
                    }}
                    placeholder="Nombre del servicio"
                    required
                    style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }}
                  />
                  <datalist id="admin-barber-services">
                    {servicios.map(service => <option key={service.id} value={service.nombre} />)}
                  </datalist>
                  <input aria-label="Precio del servicio del administrador" type="number" min="0" value={adminServicePrice} onChange={event => setAdminServicePrice(event.target.value)} placeholder="Valor COP" required style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
                  <select aria-label="Método de pago del servicio del administrador" value={adminPaymentMethod} onChange={event => setAdminPaymentMethod(event.target.value)} style={{ backgroundColor: '#020617', color: '#34d399', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }}>
                    <option value="efectivo">Efectivo</option>
                    <option value="transferencia">Transferencia</option>
                  </select>
                  <button type="submit" disabled={adminServiceSaving} style={{ backgroundColor: adminServiceSaving ? '#475569' : '#059669', color: '#fff', border: 0, borderRadius: '6px', padding: '8px', fontSize: '11px', fontWeight: 'bold', cursor: adminServiceSaving ? 'wait' : 'pointer' }}>
                    {adminServiceSaving ? 'Guardando…' : 'Registrar atención'}
                  </button>
                </form>
              )}
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '10px' }}>
            {citasAdmin.map(appointment => (
              <article key={appointment.id} style={{ backgroundColor: '#0f172a', border: '1px solid #334155', borderRadius: '9px', padding: '11px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                  <strong style={{ color: '#fff', fontSize: '12px' }}>{appointment.cliente}</strong>
                  <span style={{ color: appointment.estado === 'completada' ? '#34d399' : appointment.estado === 'cancelada' ? '#fca5a5' : '#fbbf24', fontSize: '10px', fontWeight: 'bold' }}>{appointment.estado}</span>
                </div>
                <p style={{ margin: '5px 0', color: '#cbd5e1', fontSize: '10px' }}>{appointment.servicio} · {appointment.fecha} {appointment.hora}</p>
                <strong style={{ color: '#34d399', fontSize: '11px' }}>${appointmentRevenue(appointment).toLocaleString('es-CO')}</strong>
                {appointment.estado !== 'completada' && appointment.estado !== 'cancelada' && (
                  <button type="button" onClick={() => onActualizarCita(appointment.id, { estado: 'completada', registradoEnApp: true }).catch(error => alert(error.message || 'No se pudo marcar la atención como completada.'))} style={{ display: 'block', marginTop: '8px', padding: '6px 9px', backgroundColor: '#064e3b', color: '#34d399', border: '1px solid #059669', borderRadius: '5px', fontSize: '10px', fontWeight: 'bold', cursor: 'pointer' }}>
                    Marcar corte completado
                  </button>
                )}
              </article>
            ))}
            {!citasAdmin.length && <p style={{ gridColumn: '1 / -1', margin: 0, padding: '16px', backgroundColor: '#0f172a', borderRadius: '8px', color: '#94a3b8', textAlign: 'center', fontSize: '11px' }}>Todavía no tienes citas asignadas.</p>}
          </div>
        </section>
      )}

      {tab === 'incentivos' && (
        <SaasModuleAccess modules={tenantModules} moduleKey="barberIncentives" label="Incentivos para barberos y sillas">
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.4)', padding: '16px', borderRadius: '12px' }}>
            <h3 style={{ margin: '0 0 10px 0', color: '#fbbf24', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Gift style={{ width: '16px', height: '16px' }} /> Crear / Configurar Nuevo Incentivo o Bono
            </h3>
            <form onSubmit={handleCrearIncentivo} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>Título del Incentivo:</label>
                <input type="text" placeholder="Ej: Bono Especial Fin de Semana" value={nuevoIncTitulo} onChange={(e) => setNuevoIncTitulo(e.target.value)} style={{ width: '100%', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px', boxSizing: 'border-box' }} required />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>Tipo de Regla:</label>
                <select value={nuevoIncTipo} onChange={(e) => setNuevoIncTipo(e.target.value)} style={{ width: '100%', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px', boxSizing: 'border-box' }}>
                  <option value="cumpleanos">Descuento Cumpleaños (Cliente)</option>
                  <option value="barbero">Premio / Meta Barbero</option>
                  <option value="bono_especial">Bono Directo en Dinero / Porcentaje</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>Destinatario:</label>
                <select value={nuevoIncDestinatario} onChange={(e) => setNuevoIncDestinatario(e.target.value)} style={{ width: '100%', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px', boxSizing: 'border-box' }}>
                  <option value="Todos los Clientes">Todos los Clientes</option>
                  <option value="Todos los Barberos">Todos los Barberos</option>
                  {barberosDeEstaSede.filter(b => !b.esBarberoAdministrador).map(b => (
                    <option key={b.id} value={b.nombre}>Barbero: {b.nombre}</option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>Porcentaje de Descuento/Premio (%):</label>
                <input type="number" value={nuevoIncPorcentaje} onChange={(e) => setNuevoIncPorcentaje(e.target.value)} style={{ width: '100%', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px', boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>Meta de Citas (Si aplica para barbero):</label>
                <input type="number" value={nuevoIncMeta} onChange={(e) => setNuevoIncMeta(e.target.value)} style={{ width: '100%', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px', boxSizing: 'border-box' }} />
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>Descripción:</label>
                <input type="text" placeholder="Detalle breve del incentivo..." value={nuevoIncDesc} onChange={(e) => setNuevoIncDesc(e.target.value)} style={{ width: '100%', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px', boxSizing: 'border-box' }} />
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <button type="submit" style={{ backgroundColor: '#f59e0b', color: '#020617', fontWeight: 'bold', padding: '10px 16px', borderRadius: '6px', border: 'none', cursor: 'pointer', fontSize: '12px' }}>Crear y Aplicar Incentivo</button>
              </div>
            </form>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '12px' }}>
            {incentivos.map(i => (
              <div key={i.id} style={{ backgroundColor: '#0f172a', border: i.activo ? '1px solid #059669' : '1px solid #64748b', padding: '14px', borderRadius: '10px', display: 'flex', flexDirection: 'column', gap: '8px', boxSizing: 'border-box' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <h4 style={{ margin: 0, color: '#fff', fontSize: '13px' }}>{i.titulo}</h4>
                    <span style={{ fontSize: '10px', color: '#fbbf24', background: 'rgba(245,158,11,0.1)', padding: '2px 6px', borderRadius: '4px', display: 'inline-block', marginTop: '2px' }}>Destinatario: {i.destinatario || 'General'}</span>
                  </div>
                  <span style={{ fontSize: '10px', fontWeight: 'bold', padding: '2px 6px', borderRadius: '4px', backgroundColor: i.activo ? 'rgba(5,150,105,0.2)' : 'rgba(100,116,139,0.2)', color: i.activo ? '#34d399' : '#94a3b8' }}>
                    {i.activo ? 'Activo' : 'Pausado'}
                  </span>
                </div>
                <p style={{ fontSize: '11px', color: '#cbd5e1', margin: 0 }}>{i.descripcion}</p>
                <div style={{ fontSize: '11px', color: '#38bdf8' }}>
                  {i.porcentaje ? `Beneficio: ${i.porcentaje}%` : ''} {i.metaCitas ? `| Meta: ${i.metaCitas} citas` : ''}
                </div>
                <div style={{ display: 'flex', gap: '6px', marginTop: 'auto', paddingTop: '8px', borderTop: '1px solid #1e293b' }}>
                  <button type="button" onClick={() => handleToggleIncentivo(i.id)} style={{ flex: 1, backgroundColor: i.activo ? '#78350f' : '#065f46', color: i.activo ? '#fcd34d' : '#34d399', border: 'none', padding: '6px', borderRadius: '4px', fontSize: '10px', fontWeight: 'bold', cursor: 'pointer' }}>
                    {i.activo ? 'Pausar' : 'Reanudar'}
                  </button>
                  <button type="button" onClick={() => handleEliminarIncentivo(i.id)} style={{ backgroundColor: '#450a0a', color: '#f87171', border: '1px solid #ef4444', padding: '6px 8px', borderRadius: '4px', fontSize: '10px', fontWeight: 'bold', cursor: 'pointer' }}>
                    Eliminar
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
        </SaasModuleAccess>
      )}

      {tab === 'barberos' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {!isBasicMode && <div style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.4)', padding: '16px', borderRadius: '12px' }}>
            <h3 style={{ margin: '0 0 10px 0', color: '#fbbf24', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <DollarSign style={{ width: '16px', height: '16px' }} /> Configuración Flexible de Cobro por Silla (Monto Fijo o Porcentaje)
            </h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>Modalidad de Cobro:</label>
                <select 
                  value={chairFeeConfig.tipo} 
                  onChange={(e) => {
                    const nuevo = { ...chairFeeConfig, tipo: e.target.value };
                    setChairFeeConfig(nuevo);
                  }}
                  style={{ width: '100%', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '12px' }}
                >
                  <option value="fijo">Valor Fijo en Dinero ($)</option>
                  <option value="porcentaje">Porcentaje de Comisión (%)</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>
                  {chairFeeConfig.tipo === 'fijo' ? 'Valor a Cobrar por Silla ($):' : 'Porcentaje de Silla (%):'}
                </label>
                <input 
                  type="number" 
                  value={chairFeeConfig.valor} 
                  onChange={(e) => {
                    const nuevo = { ...chairFeeConfig, valor: Number(e.target.value) };
                    setChairFeeConfig(nuevo);
                  }}
                  style={{ width: '100%', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '12px', boxSizing: 'border-box' }}
                />
              </div>
            </div>
          </div>}

          <form onSubmit={handleAgregarBarbero} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '6px', backgroundColor: '#0f172a', padding: '10px', borderRadius: '8px', border: '1px solid rgba(245, 158, 11, 0.3)' }}>
            <input type="text" placeholder="Nombre completo..." value={nuevoNombreBarbero} onChange={(e) => setNuevoNombreBarbero(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '11px' }} required />
            <input type="text" placeholder="Usuario login" value={nuevoUsernameBarbero} onChange={(e) => setNuevoUsernameBarbero(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '11px' }} required />
            <input type="password" placeholder="Contraseña" value={nuevaClaveBarbero} onChange={(e) => setNuevaClaveBarbero(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '11px' }} required />
            {supabaseConfigured && <input type="email" placeholder="Correo de acceso (Supabase)" value={nuevoEmailBarbero} onChange={(e) => setNuevoEmailBarbero(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '11px' }} required />}
            <input type="text" placeholder="Especialidad" value={especialidad} onChange={(e) => setEspecialidad(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '11px' }} />
            {isDeveloperView && <SubscriptionPlanSelector value={newBarberPlan} onChange={setNewBarberPlan} label="Plan del nuevo barbero" />}
            <button type="submit" style={{ backgroundColor: '#f59e0b', color: '#020617', border: 'none', padding: '6px', borderRadius: '4px', fontWeight: 'bold', cursor: 'pointer', fontSize: '11px', gridColumn: '1 / -1' }}>Registrar Nuevo Barbero en {tenantActivo.nombreBarberia}</button>
          </form>

          {tenantActivo?.barberSelfManagementEnabled !== true && (
            <p role="status" style={{ margin: 0, color: '#94a3b8', fontSize: '10px' }}>
              El permiso de autogestión / nivel superior está deshabilitado por el desarrollador para esta sede.
            </p>
          )}
          {selfManagementPermissionError && <p role="alert" style={{ margin: 0, color: '#fca5a5', fontSize: '10px' }}>{selfManagementPermissionError}</p>}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '12px' }}>
            {barberosDeEstaSede.map(b => (
              <div key={b.id} style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.3)', padding: '12px', borderRadius: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div>
                  <h4 style={{ margin: 0, color: '#fff', fontSize: '13px' }}>{b.nombre}</h4>
                  <p style={{ margin: '2px 0', fontSize: '10px', color: '#fbbf24' }}>
                    Usuario: {b.username} · Las contraseñas no se muestran; deben restablecerse de forma segura.
                  </p>
                  <p style={{ margin: '2px 0', fontSize: '10px', color: barberoBloqueado(b, currentTime) ? '#f43f5e' : '#34d399' }}>
                    Estado Cuenta: {cicloDePagoVencido(b, currentTime) ? 'Suscripción vencida' : barberoAccesoAnulado(b) ? 'Anulado / bloqueado' : 'Activo'} · Suscripción: {etiquetaSuscripcion(b, currentTime)} · {inactivoPorDias(b, currentTime) ? 'Sin actividad ≥30 días' : 'Actividad reciente'}
                  </p>
                  {b.outOfHoursPaused && <p style={{ margin: '4px 0', color: '#fbbf24', fontSize: '10px' }}>Pausa por horario habitual activa; no afecta silla ni pagos.</p>}
                </div>
                {!b.esBarberoAdministrador && tenantActivo?.barberSelfManagementEnabled === true && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: '7px', color: '#bfdbfe', fontSize: '10px' }}>
                    <input
                      type="checkbox"
                      aria-label={`Autogestión / nivel superior para ${b.nombre}`}
                      checked={b.barberSelfManagement?.enabled === true}
                      disabled={selfManagementPermissionSavingId === b.id}
                      onChange={event => toggleBarberSelfManagement(b, event.target.checked)}
                    />
                    {selfManagementPermissionSavingId === b.id ? 'Guardando permiso…' : 'Autogestión / nivel superior'}
                  </label>
                )}
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                  <button type="button" onClick={() => cambiarPausaFueraHorario(b)} disabled={outsideHoursSavingId === b.id} style={{ backgroundColor: b.outOfHoursPaused ? '#065f46' : '#78350f', color: '#fff', border: 'none', padding: '4px 8px', borderRadius: '4px', fontSize: '10px', fontWeight: 'bold', cursor: outsideHoursSavingId === b.id ? 'wait' : 'pointer' }}>
                    {outsideHoursSavingId === b.id ? 'Guardando…' : b.outOfHoursPaused ? 'Reanudar por horario' : 'Pausar por horario'}
                  </button>
                  <button type="button" onClick={() => toggleBarberLock(b.id, b.nombre)} disabled={cicloDePagoVencido(b, currentTime)} style={{ backgroundColor: barberoAccesoAnulado(b) ? '#065f46' : '#92400e', color: barberoAccesoAnulado(b) ? '#34d399' : '#fef3c7', border: 'none', padding: '4px 8px', borderRadius: '4px', fontSize: '10px', fontWeight: 'bold', cursor: 'pointer' }}>
                    {cicloDePagoVencido(b, currentTime) ? 'Suscripción vencida' : barberoAccesoAnulado(b) ? 'Activar acceso' : 'Bloquear acceso'}
                  </button>

                  <button type="button" onClick={() => handleEliminarBarberoDefinitivo(b.id, b.nombre)} style={{ backgroundColor: '#450a0a', color: '#f87171', border: '1px solid #ef4444', padding: '4px 8px', borderRadius: '4px', fontSize: '10px', fontWeight: 'bold', cursor: 'pointer', marginLeft: 'auto' }}>
                    🗑️ Eliminar Perfil
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'servicios' && (
        <SaasModuleAccess modules={tenantModules} moduleKey="servicePricing" label="Servicios y precios">
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <form onSubmit={handleAgregarServicio} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '8px', backgroundColor: '#0f172a', padding: '12px', borderRadius: '10px', border: '1px solid rgba(245, 158, 11, 0.3)' }}>
            <input type="text" placeholder="Nombre nuevo corte / servicio..." value={nombreServ} onChange={(e) => setNombreServ(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} required />
            <input type="number" placeholder="Precio ($)" value={precioServ} onChange={(e) => setPrecioServ(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} required />
            <input type="text" placeholder="Duración (ej: 30 min)" value={duracionServ} onChange={(e) => setDuracionServ(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
            <button type="submit" style={{ backgroundColor: '#f59e0b', color: '#020617', border: 'none', padding: '8px', borderRadius: '6px', fontWeight: 'bold', cursor: 'pointer', fontSize: '11px' }}>Crear Servicio</button>
          </form>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
            {servicios.map(s => (
              <div key={s.id} style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.3)', padding: '12px', borderRadius: '10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <h4 style={{ margin: 0, color: '#fff', fontSize: '13px' }}>{s.nombre}</h4>
                  <p style={{ margin: '4px 0', color: '#34d399', fontWeight: 'bold' }}>${s.precio.toLocaleString()}</p>
                  <span style={{ fontSize: '10px', color: '#94a3b8' }}>⏱️ {s.duracion}</span>
                </div>
                <button type="button" onClick={() => handleEliminarServicioAdmin(s.id, s.nombre)} style={{ backgroundColor: '#450a0a', color: '#f87171', border: 'none', padding: '4px 8px', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>Eliminar</button>
              </div>
            ))}
          </div>
        </div>
        </SaasModuleAccess>
      )}

      {tab === 'productos' && (
        <SaasModuleAccess modules={tenantModules} moduleKey="inventory" label="Inventario">
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <form onSubmit={handleAgregarProducto} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '6px', backgroundColor: '#0f172a', padding: '10px', borderRadius: '8px', border: '1px solid rgba(245, 158, 11, 0.3)' }}>
            <input type="text" placeholder="Producto..." value={nombreProd} onChange={(e) => setNombreProd(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '11px' }} required />
            <input type="number" placeholder="Precio ($)" value={precioProd} onChange={(e) => setPrecioProd(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '11px' }} required />
            <input type="number" placeholder="Stock" value={stockProd} onChange={(e) => setStockProd(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '11px' }} required />
            <button type="submit" style={{ backgroundColor: '#f59e0b', color: '#020617', border: 'none', padding: '6px', borderRadius: '4px', fontWeight: 'bold', cursor: 'pointer', fontSize: '11px' }}>Guardar</button>
          </form>

          <div style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.3)', borderRadius: '8px', padding: '12px', overflowX: 'auto' }}>
            <table style={{ width: '100%', textAlign: 'left', fontSize: '11px', color: '#cbd5e1' }}>
              <thead>
                <tr style={{ color: '#fbbf24', borderBottom: '1px solid #334155' }}>
                  <th style={{ padding: '6px' }}>Producto</th>
                  <th style={{ padding: '6px' }}>Precio</th>
                  <th style={{ padding: '6px' }}>Stock / Alerta</th>
                  <th style={{ padding: '6px', textAlign: 'right' }}>Acción</th>
                </tr>
              </thead>
              <tbody>
                {productos.map(p => {
                  const stockBajo = p.stock <= 5;
                  return (
                    <tr key={p.id} style={{ borderBottom: '1px solid #1e293b' }}>
                      <td style={{ padding: '6px', fontWeight: 'bold', color: '#fff' }}>{p.nombre}</td>
                      <td style={{ padding: '6px', color: '#34d399' }}>${p.precio.toLocaleString()}</td>
                      <td style={{ padding: '6px' }}>
                        {p.stock} u. {stockBajo && <span style={{ color: '#f87171', fontWeight: 'bold', marginLeft: '4px' }}>⚠️ ¡Stock bajo, reabastecer!</span>}
                      </td>
                      <td style={{ padding: '6px', textAlign: 'right' }}>
                        <button type="button" onClick={() => handleEliminarProductoAdmin(p.id, p.nombre)} style={{ backgroundColor: '#450a0a', color: '#f87171', border: 'none', padding: '4px 8px', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>Eliminar</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        </SaasModuleAccess>
      )}

      {tab === 'config_admin' && (
        <SaasModuleAccess modules={tenantModules} moduleKey="scheduleSettings" label="Ajustes y tiempos">
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', maxWidth: '520px' }}>
          <div style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.3)', padding: '16px', borderRadius: '12px' }}>
            <h3 style={{ margin: '0 0 8px 0', color: '#fbbf24', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Clock style={{ width: '16px', height: '16px' }} /> Bloqueo de citas por fecha y turno
            </h3>
            <p style={{ fontSize: '11px', color: '#94a3b8', margin: '0 0 10px 0' }}>Elige una fecha y bloquea un turno o el día completo. Los cambios se guardan en la sede.</p>
            <form onSubmit={agregarCierreAgenda} style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              <input
                type="date"
                value={blackoutDate}
                onChange={(e) => setBlackoutDate(e.target.value)}
                required
                style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }}
              />
              <select value={blackoutShift} onChange={(e) => setBlackoutShift(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }}>
                <option value="Mañana">Mañana</option>
                <option value="Tarde">Tarde</option>
                <option value="Noche">Noche</option>
                <option value="Día completo">Día completo</option>
              </select>
              <button type="submit" style={{ backgroundColor: '#f59e0b', color: '#020617', border: 'none', padding: '8px 12px', borderRadius: '6px', fontSize: '11px', fontWeight: 'bold', cursor: 'pointer' }}>Bloquear citas</button>
            </form>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '10px' }}>
              {bookingBlackouts.map(cierre => (
                <div key={`${cierre.date}-${cierre.shift}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', color: '#cbd5e1', fontSize: '11px', backgroundColor: '#020617', padding: '8px', borderRadius: '6px' }}>
                  <span>{cierre.date} · {cierre.shift}</span>
                  <button type="button" onClick={() => eliminarCierreAgenda(cierre)} style={{ backgroundColor: '#450a0a', color: '#f87171', border: 'none', padding: '4px 8px', borderRadius: '4px', cursor: 'pointer', fontSize: '10px' }}>Desbloquear</button>
                </div>
              ))}
            </div>
          </div>

          <div style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.3)', padding: '16px', borderRadius: '12px' }}>
            <h3 style={{ margin: '0 0 8px 0', color: '#fbbf24', fontSize: '15px' }}>🛑 Control de Pausa / Bloqueo General Sede</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#020617', padding: '10px', borderRadius: '8px', border: '1px solid #334155' }}>
                <span style={{ fontSize: '12px', fontWeight: 'bold', color: '#fff' }}>Sede: {agendaPausadaSede ? 'Pausada (Cerrada)' : 'Activa (Abierta)'}</span>
                <button type="button" onClick={handleTogglePausarSede} style={{ backgroundColor: agendaPausadaSede ? '#065f46' : '#78350f', color: agendaPausadaSede ? '#34d399' : '#fcd34d', border: 'none', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontSize: '11px', fontWeight: 'bold' }}>
                  {agendaPausadaSede ? 'Activar Sede' : 'Pausar Sede'}
                </button>
              </div>
            </div>
          </div>

          <div style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.3)', padding: '16px', borderRadius: '12px' }}>
            <h3 style={{ margin: '0 0 8px 0', color: '#fbbf24', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Edit3 style={{ width: '16px', height: '16px' }} /> Cambiar Nombre de la Barbería
            </h3>
            <form onSubmit={handleGuardarNombreBarberia} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <input 
                type="text" 
                value={nombreNegocioInput} 
                onChange={(e) => setNombreNegocioInput(e.target.value)} 
                style={{ width: '100%', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '12px', boxSizing: 'border-box' }} 
                required 
              />
              <button type="submit" style={{ backgroundColor: '#f59e0b', color: '#020617', fontWeight: 'bold', padding: '10px', borderRadius: '6px', border: 'none', cursor: 'pointer' }}>
                Actualizar Nombre
              </button>
            </form>
          </div>

          {supabaseConfigured && !isDeveloperView && <div style={{ backgroundColor: '#0f172a', border: '1px solid #3b82f6', padding: '16px', borderRadius: '12px' }}>
            <h3 style={{ margin: '0 0 8px 0', color: '#60a5fa', fontSize: '15px' }}>Cambiar mi contraseña de administrador</h3>
            <p style={{ fontSize: '11px', color: '#94a3b8', margin: '0 0 10px 0' }}>La contraseña se actualizará en tu cuenta de acceso.</p>
            <form onSubmit={handleCambiarClaveAdmin} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px' }}>
              <input type="password" autoComplete="new-password" aria-label="Nueva contraseña de administrador" placeholder="Nueva contraseña (mínimo 8 caracteres)" value={nuevaClaveAdmin} onChange={(e) => setNuevaClaveAdmin(e.target.value)} minLength={8} required style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
              <input type="password" autoComplete="new-password" aria-label="Confirmar contraseña de administrador" placeholder="Confirmar nueva contraseña" value={confirmarClaveAdmin} onChange={(e) => setConfirmarClaveAdmin(e.target.value)} minLength={8} required style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
              <button type="submit" style={{ backgroundColor: '#3b82f6', color: '#fff', fontWeight: 'bold', padding: '8px 16px', borderRadius: '6px', border: 'none', cursor: 'pointer', fontSize: '12px' }}>Actualizar contraseña</button>
            </form>
          </div>}

          {!supabaseConfigured && <div style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.3)', padding: '16px', borderRadius: '12px' }}>
            <h3 style={{ margin: '0 0 10px 0', color: '#fbbf24', fontSize: '15px' }}>Credenciales de Administrador ({tenantActivo?.nombreBarberia})</h3>
            <form onSubmit={handleActualizarCredencialesAdmin} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>Nombre Visible</label>
                <input type="text" value={nuevoNombreAdmin} onChange={(e) => setNuevoNombreAdmin(e.target.value)} style={{ width: '100%', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '12px', boxSizing: 'border-box' }} required />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>Nuevo Usuario Admin</label>
                <input type="text" value={nuevoUserAdmin} onChange={(e) => setNuevoUserAdmin(e.target.value)} style={{ width: '100%', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '12px', boxSizing: 'border-box' }} required />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>Nueva Contraseña</label>
                <input type="password" value={nuevoPassAdmin} onChange={(e) => setNuevoPassAdmin(e.target.value)} style={{ width: '100%', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '12px', boxSizing: 'border-box' }} required />
              </div>
              <button type="submit" style={{ backgroundColor: '#f59e0b', color: '#020617', fontWeight: 'bold', padding: '10px', borderRadius: '6px', border: 'none', cursor: 'pointer', marginTop: '6px' }}>Guardar Nuevas Credenciales</button>
            </form>
          </div>}
        </div>
        </SaasModuleAccess>
      )}

      {tab === 'guide' && <RoleGuide role="admin" />}

      {citaAReasignar && (
        <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(2, 6, 23, 0.85)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50, padding: '16px' }}>
          <div style={{ backgroundColor: '#0f172a', border: '1px solid #3b82f6', borderRadius: '16px', maxWidth: '380px', width: '100%', padding: '20px' }}>
            <h3 style={{ margin: '0 0 8px 0', color: '#60a5fa', fontSize: '15px' }}>Reasignar Cita por Ausencia</h3>
            <p style={{ fontSize: '11px', color: '#94a3b8', margin: '0 0 12px 0' }}>Cliente: <strong>{citaAReasignar.cliente}</strong> ({citaAReasignar.servicio})</p>
             
            <form onSubmit={handleReasignarCitaSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <label style={{ fontSize: '11px', color: '#cbd5e1' }}>Seleccionar Nuevo Barbero Disponible:</label>
              <select value={nuevoBarberoDestino} onChange={(e) => setNuevoBarberoDestino(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '12px' }}>
                {barberosDeEstaSede.map(b => <option key={b.id} value={b.nombre}>{b.nombre}</option>)}
              </select>
              <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
                <button type="button" onClick={() => setCitaAReasignar(null)} style={{ flex: 1, backgroundColor: '#334155', color: '#fff', padding: '8px', borderRadius: '6px', border: 'none', cursor: 'pointer' }}>Cancelar</button>
                <button type="submit" style={{ flex: 1, backgroundColor: '#3b82f6', color: '#fff', padding: '8px', borderRadius: '6px', border: 'none', fontWeight: 'bold', cursor: 'pointer' }}>Reasignar</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function VistaSuperAdmin({ usuarioAutenticado, platformDeveloperConfig, setPlatformDeveloperConfig, onToggleTenantSelfManagement, onToggleDeveloperAccount, currentTime, citas, setCitas, devConfig, setDevConfig, guardarConfiguracionPlataforma, barberos, setBarberos, tenants, setTenants, perfilesIndependientes, setPerfilesIndependientes, onSaveProfileFields, setActiveRole, setTenantVistaDesarrolladorId, setPerfilVistaDesarrolladorId, setBarberoVistaDesarrolladorId, onBeginInspection, setPlatformSettingsError, incentivos, setIncentivos, credencialesAdmin, setCredencialesAdmin, superAdminCreds, setSuperAdminCreds }) {
  const [nombrePlataforma, setNombrePlataforma] = useState(devConfig?.nombrePlataforma || 'GOL CUT BARBER');
  const [whatsapp, setWhatsapp] = useState(devConfig?.whatsappSoporte || '573001234567');
  const [nuevaClaveDesarrollador, setNuevaClaveDesarrollador] = useState('');
  const [confirmarClaveDesarrollador, setConfirmarClaveDesarrollador] = useState('');
  const [cleanupRunning, setCleanupRunning] = useState(false);
  const [tenantSelfManagementSavingId, setTenantSelfManagementSavingId] = useState('');
  const [tenantSelfManagementError, setTenantSelfManagementError] = useState('');
  const [developerVisibilitySavingId, setDeveloperVisibilitySavingId] = useState('');
  const [systemSettings, setSystemSettings] = useState({
    auto_cleanup_enabled: false,
    production_shield_enabled: false,
    retention_months: 3,
    last_cleanup_at: null
  });
  const [systemSettingsLoading, setSystemSettingsLoading] = useState(supabaseConfigured);
  const [systemSettingsSaving, setSystemSettingsSaving] = useState(false);
  const [systemSettingsError, setSystemSettingsError] = useState('');
  const [saasPlans, setSaasPlans] = useState([]);
  const [saasPlansLoading, setSaasPlansLoading] = useState(supabaseConfigured);
  const [saasPlansError, setSaasPlansError] = useState('');
  const [saasPlanSaving, setSaasPlanSaving] = useState(false);
  const [editingSaasPlanId, setEditingSaasPlanId] = useState(null);
  const [platformNotices, setPlatformNotices] = useState([]);
  const [platformNoticesError, setPlatformNoticesError] = useState('');
  const [platformNoticeSaving, setPlatformNoticeSaving] = useState(false);
  const [noticeTitle, setNoticeTitle] = useState('');
  const [noticeMessage, setNoticeMessage] = useState('');
  const [noticeLevel, setNoticeLevel] = useState('info');
  const [noticeScope, setNoticeScope] = useState('all');
  const [noticeTenantId, setNoticeTenantId] = useState('');
  const [noticeUserId, setNoticeUserId] = useState('');
  const [barberNews, setBarberNews] = useState([]);
  const [barberNewsError, setBarberNewsError] = useState('');
  const [accountEmailsByUserId, setAccountEmailsByUserId] = useState({});
  const [accountEmailsError, setAccountEmailsError] = useState('');
  const [seenBarberNewsIds, setSeenBarberNewsIds] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('gol_cut_seen_barber_news') || '[]');
    } catch {
      return [];
    }
  });
  const [hiddenBarberNewsIds, setHiddenBarberNewsIds] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('gol_cut_hidden_barber_news') || '[]');
    } catch {
      return [];
    }
  });
  const [barberNewsDeletingId, setBarberNewsDeletingId] = useState('');
  const [newSaasPlan, setNewSaasPlan] = useState({
    name: '',
    target_role: 'barbershop',
    profile: 'basic',
    duration_days: 30,
    max_barbers: 4,
    price_cop: 0,
    components: null
  });
  const saasPlanComponentsForForm = newSaasPlan.components
    || defaultSaasPlanComponents(newSaasPlan.name, newSaasPlan.target_role, newSaasPlan.profile);
  const platformSettingsRequest = useRef(0);
  const tenantsDeBarberia = tenants.filter(tenant => tenant.entityType !== 'independent');
  const developerSettingsProfileId = usuarioAutenticado?.id
    || usuarioAutenticado?.username
    || usuarioAutenticado?.email
    || '';
  const developerSettingsSync = useRef({
    profileId: developerSettingsProfileId,
    awaitingConfig: !platformDeveloperConfig
  });

  useEffect(() => {
    if (!supabaseConfigured || !usuarioAutenticado?.id) return undefined;
    let active = true;
    requestStaffApi('/api/dev/account-emails', { method: 'GET' })
      .then(result => {
        if (!active) return;
        const emailMap = (result.userEmails || []).reduce((map, item) => {
          map[item.userId] = item.email;
          return map;
        }, {});
        setAccountEmailsByUserId(emailMap);
        setAccountEmailsError('');
      })
      .catch(error => {
        if (active) setAccountEmailsError(error.message || 'No se pudieron cargar los correos de las cuentas.');
      });
    return () => {
      active = false;
    };
  }, [usuarioAutenticado?.id]);

  useEffect(() => {
    const sync = developerSettingsSync.current;
    if (sync.profileId !== developerSettingsProfileId) {
      sync.profileId = developerSettingsProfileId;
      sync.awaitingConfig = true;
      setDeveloperSettingsSaving(false);
      setDeveloperSettingsError('');
      setDeveloperSettingsMessage('');
    }
    if (!platformDeveloperConfig) {
      sync.awaitingConfig = true;
      return;
    }
    if (sync.awaitingConfig) {
      setHeartbeatEnabled(platformDeveloperConfig.dev_heartbeat_enabled === true);
      setInactivityDays(String(platformDeveloperConfig.dev_inactivity_days ?? 30));
      sync.awaitingConfig = false;
    }
  }, [developerSettingsProfileId, platformDeveloperConfig]);

  useEffect(() => {
    if (!supabaseConfigured || !supabase) {
      setActivationRevenueLoading(false);
      return undefined;
    }
    let active = true;
    setActivationRevenueLoading(true);
    loadActivationCodeFinancials(supabase)
      .then(revenue => {
        if (active) {
          setActivationRevenue(revenue);
          setActivationRevenueError('');
        }
      })
      .catch(error => {
        if (active) setActivationRevenueError(error.message || 'No se pudieron cargar los ingresos de PIN.');
      })
      .finally(() => {
        if (active) setActivationRevenueLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);
  
  const [nuevoSuperUser, setNuevoSuperUser] = useState(superAdminCreds.username);
  const [nuevoSuperPass, setNuevoSuperPass] = useState(superAdminCreds.password);
  const [nuevoSuperNombre, setNuevoSuperNombre] = useState(superAdminCreds.nombre);

  const [nuevoNombreBarberia, setNuevoNombreBarberia] = useState('');
  const [nuevoDuenoBarberia, setNuevoDuenoBarberia] = useState('');
  const [nuevoWpBarberia, setNuevoWpBarberia] = useState('');
  const [nuevoUserTenant, setNuevoUserTenant] = useState('');
  const [nuevoEmailTenant, setNuevoEmailTenant] = useState('');
  const [nuevoPassTenant, setNuevoPassTenant] = useState('');
  const [newTenantPlan, setNewTenantPlan] = useState(defaultSubscriptionPlan);
  const [newTenantSaasPlanId, setNewTenantSaasPlanId] = useState('');
  const [newTenantMaxBarbers, setNewTenantMaxBarbers] = useState(1);
  const [newTenantPriceCop, setNewTenantPriceCop] = useState(0);
  const [newTenantShowPlanInfo, setNewTenantShowPlanInfo] = useState(false);
  const [newTenantFeatureModules, setNewTenantFeatureModules] = useState(() => normalizeSaasModules(null, false));

  const [tenantEditandoId, setTenantEditandoId] = useState(null);
  const [editTenantNombre, setEditTenantNombre] = useState('');
  const [editTenantDueno, setEditTenantDueno] = useState('');
  const [editTenantUser, setEditTenantUser] = useState('');
  const [editTenantPass, setEditTenantPass] = useState('');
  const [editTenantWp, setEditTenantWp] = useState('');
  const [editTenantEmail, setEditTenantEmail] = useState('');
  const [editMembershipTargetId, setEditMembershipTargetId] = useState(null);
  const [editMembershipTargetKind, setEditMembershipTargetKind] = useState(null);
  const [editMembershipPlanId, setEditMembershipPlanId] = useState('');
  const [editMembershipPlanName, setEditMembershipPlanName] = useState('');
  const [editMembershipProfile, setEditMembershipProfile] = useState('personal');
  const [editMembershipUiMode, setEditMembershipUiMode] = useState('full');
  const [editMembershipMaxBarbers, setEditMembershipMaxBarbers] = useState(4);
  const [editMembershipPriceCop, setEditMembershipPriceCop] = useState(0);
  const [editMembershipShowPlanInfo, setEditMembershipShowPlanInfo] = useState(false);
  const [editMembershipFeatureModules, setEditMembershipFeatureModules] = useState(() => normalizeSaasModules(null, true));
  const [editMembershipQuickTurnEnabled, setEditMembershipQuickTurnEnabled] = useState(false);
  const [previousMembershipConfigs, setPreviousMembershipConfigs] = useState({});

  const [barberoEditandoClave, setBarberoEditandoClave] = useState(null);
  const [nuevaClaveBarberoDev, setNuevaClaveBarberoDev] = useState('');
  const [barberoEditandoNombre, setBarberoEditandoNombre] = useState(null);
  const [nuevoNombreBarberoDev, setNuevoNombreBarberoDev] = useState('');
  const [nuevoCorreoBarberoDev, setNuevoCorreoBarberoDev] = useState('');
  const [cuentaRestableciendoId, setCuentaRestableciendoId] = useState(null);
  const [nuevaClaveCuenta, setNuevaClaveCuenta] = useState('');

  const [perfilIndepEditandoId, setPerfilIndepEditandoId] = useState(null);
  const [editIndepNombre, setEditIndepNombre] = useState('');
  const [editIndepPropietario, setEditIndepPropietario] = useState('');
  const [editIndepUser, setEditIndepUser] = useState('');
  const [editIndepClave, setEditIndepClave] = useState('');
  const [editIndepEmail, setEditIndepEmail] = useState('');

  const [nuevoIndepNombre, setNuevoIndepNombre] = useState('');
  const [nuevoIndepPropietario, setNuevoIndepPropietario] = useState('');
  const [nuevoIndepUser, setNuevoIndepUser] = useState('');
  const [nuevoEmailIndep, setNuevoEmailIndep] = useState('');
  const [nuevoIndepPass, setNuevoIndepPass] = useState('');
  const [newIndependentPlan, setNewIndependentPlan] = useState(defaultSubscriptionPlan);
  const [newIndependentSaasPlanId, setNewIndependentSaasPlanId] = useState('');
  const [newIndependentMaxBarbers, setNewIndependentMaxBarbers] = useState(1);
  const [newIndependentPriceCop, setNewIndependentPriceCop] = useState(0);
  const [newIndependentShowPlanInfo, setNewIndependentShowPlanInfo] = useState(false);
  const [newIndependentFeatureModules, setNewIndependentFeatureModules] = useState(() => normalizeSaasModules(null, false));
  const [newIndependentSuppliesEnabled, setNewIndependentSuppliesEnabled] = useState(false);
  const [newIndependentShowChairRent, setNewIndependentShowChairRent] = useState(false);
  const [editMembershipIndependentSuppliesEnabled, setEditMembershipIndependentSuppliesEnabled] = useState(false);
  const [selfManagementControlsError, setSelfManagementControlsError] = useState('');
  const [manualAccountLockBusyKey, setManualAccountLockBusyKey] = useState('');
  const [independentWarningControlsError, setIndependentWarningControlsError] = useState('');
  const [activationCode, setActivationCode] = useState('');
  const [activationTarget, setActivationTarget] = useState('');
  const [platformControlsBusy, setPlatformControlsBusy] = useState(false);
  const [platformControlsError, setPlatformControlsError] = useState('');
  const [platformControlsMessage, setPlatformControlsMessage] = useState('');
  const [developerSettingsSaving, setDeveloperSettingsSaving] = useState(false);
  const [developerSettingsError, setDeveloperSettingsError] = useState('');
  const [developerSettingsMessage, setDeveloperSettingsMessage] = useState('');
  const [paymentMethodLabel, setPaymentMethodLabel] = useState(platformDeveloperConfig?.payment_method_label || '');
  const [paymentAccountNumber, setPaymentAccountNumber] = useState(platformDeveloperConfig?.payment_account_number || '');
  const [paymentBrebKey, setPaymentBrebKey] = useState(platformDeveloperConfig?.payment_breb_key || '');
  const [paymentAccountHolder, setPaymentAccountHolder] = useState(platformDeveloperConfig?.payment_account_holder || '');
  const [paymentLinkUrl, setPaymentLinkUrl] = useState(platformDeveloperConfig?.payment_link_url || '');
  const [heartbeatEnabled, setHeartbeatEnabled] = useState(platformDeveloperConfig?.dev_heartbeat_enabled === true);
  const [heartbeatSaving, setHeartbeatSaving] = useState(false);
  const [heartbeatError, setHeartbeatError] = useState('');
  const [heartbeatMessage, setHeartbeatMessage] = useState('');
  const [inactivityDays, setInactivityDays] = useState(String(platformDeveloperConfig?.dev_inactivity_days ?? 30));
  const [successorName, setSuccessorName] = useState(platformDeveloperConfig?.successor_name || '');
  const [successorEmail, setSuccessorEmail] = useState(platformDeveloperConfig?.successor_email || '');
  const [successorProfileId, setSuccessorProfileId] = useState('');
  const [coDeveloperAction, setCoDeveloperAction] = useState('keep');
  const [activationDays, setActivationDays] = useState('30');
  const [activationPlanType, setActivationPlanType] = useState('shop');
  const [activationPriceCop, setActivationPriceCop] = useState('');
  const [generatedPin, setGeneratedPin] = useState('');
  const [activationPinSaving, setActivationPinSaving] = useState(false);
  const [activationPinError, setActivationPinError] = useState('');
  const [activationRevenue, setActivationRevenue] = useState({
    independent: 0,
    shop: 0,
    total: 0,
    periods: { today: 0, yesterday: 0, currentMonth: 0, previousMonth: 0, currentYear: 0, previousYear: 0 }
  });
  const [activationRevenueLoading, setActivationRevenueLoading] = useState(false);
  const [activationRevenueError, setActivationRevenueError] = useState('');
  const activationRevenuePeriods = activationRevenue.periods || {};
  const formatRevenueCop = amount => new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    maximumFractionDigits: 0
  }).format(amount || 0);
  const formatRevenueVariation = (current, previous) => {
    if (previous === 0) return current === 0 ? '0,0 %' : 'Sin base anterior';
    const variation = ((current - previous) / previous) * 100;
    return `${variation > 0 ? '+' : ''}${variation.toFixed(1)} %`;
  };

  useEffect(() => {
    if (!supabaseConfigured) {
      setSaasPlansLoading(false);
      return undefined;
    }
    let active = true;
    supabase
      .from('saas_plans')
      .select('id,name,target_role,duration_days,max_barbers,price_cop,components')
      .order('name')
      .then(({ data, error }) => {
        if (error) throw error;
        if (active) {
          setSaasPlans(data || []);
          setSaasPlansError('');
        }
      })
      .catch(error => {
        if (active) setSaasPlansError(error.message || 'No se pudieron cargar los planes SaaS.');
      })
      .finally(() => {
        if (active) setSaasPlansLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!supabaseConfigured) return undefined;
    let active = true;
    const loadNotices = async () => {
      const { data, error } = await supabase
        .from('platform_notices')
        .select('*')
        .order('created_at', { ascending: false });
      if (error) throw error;
      if (active) {
        setPlatformNotices(data || []);
        setPlatformNoticesError('');
      }
    };
    loadNotices().catch(error => {
      if (active) setPlatformNoticesError(error.message || 'No se pudieron cargar los avisos.');
    });
    const timer = window.setInterval(() => {
      loadNotices().catch(error => {
        if (active) setPlatformNoticesError(error.message || 'No se pudieron actualizar los avisos.');
      });
    }, 30000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!supabaseConfigured) return undefined;
    let active = true;
    const loadBarberNews = async () => {
      const { data, error } = await supabase
        .from('audit_logs')
        .select('id,tenant_id,actor_name,action_type,details_before_after,created_at')
        .in('action_type', ['barber_created', 'barber_deleted', 'barber.created', 'barber.deleted', 'account.updated'])
        .order('created_at', { ascending: false })
        .limit(100);
      if (error) throw error;
      if (active) {
        const news = (data || []).filter(event => {
          if (event.action_type !== 'account.updated') return true;
          const details = typeof event.details_before_after === 'string'
            ? (() => { try { return JSON.parse(event.details_before_after); } catch { return {}; } })()
            : (event.details_before_after || {});
          return details.target_type === 'barber' && Boolean(details.after?.disabled_at);
        });
        setBarberNews(news);
        setBarberNewsError('');
      }
    };
    loadBarberNews().catch(error => {
      if (active) setBarberNewsError(error.message || 'No se pudieron cargar las novedades de barberos.');
    });
    const timer = window.setInterval(() => {
      loadBarberNews().catch(error => {
        if (active) setBarberNewsError(error.message || 'No se pudieron actualizar las novedades de barberos.');
      });
    }, 30000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const markBarberNewsSeen = (newsId) => {
    const updated = seenBarberNewsIds.includes(newsId)
      ? seenBarberNewsIds
      : [...seenBarberNewsIds, newsId];
    try {
      localStorage.setItem('gol_cut_seen_barber_news', JSON.stringify(updated));
      setSeenBarberNewsIds(updated);
    } catch (error) {
      setBarberNewsError(`No se pudo guardar el estado de lectura: ${error.message}`);
    }
  };

  const hideBarberNews = (newsId) => {
    const updated = hiddenBarberNewsIds.includes(newsId)
      ? hiddenBarberNewsIds
      : [...hiddenBarberNewsIds, newsId];
    try {
      localStorage.setItem('gol_cut_hidden_barber_news', JSON.stringify(updated));
      setHiddenBarberNewsIds(updated);
    } catch (error) {
      setBarberNewsError(`No se pudo ocultar la novedad: ${error.message}`);
    }
  };

  const deleteBarberNews = async (newsId) => {
    if (!supabaseConfigured || !supabase) {
      setBarberNewsError('Conecta Supabase para eliminar novedades del historial.');
      return;
    }
    if (!window.confirm('¿Eliminar definitivamente este registro del historial?')) return;
    setBarberNewsDeletingId(newsId);
    setBarberNewsError('');
    try {
      const { error } = await supabase.from('audit_logs').delete().eq('id', newsId);
      if (error) throw error;
      setBarberNews(current => current.filter(event => event.id !== newsId));
    } catch (error) {
      setBarberNewsError(error.message || 'No se pudo eliminar el registro del historial.');
    } finally {
      setBarberNewsDeletingId('');
    }
  };

  const savePlatformNotice = async (event) => {
    event.preventDefault();
    if (!noticeTitle.trim() || !noticeMessage.trim()) return;
    if (noticeScope === 'tenant' && !noticeTenantId) {
      setPlatformNoticesError('Selecciona la sede destinataria.');
      return;
    }
    if (noticeScope === 'user' && !noticeUserId) {
      setPlatformNoticesError('Selecciona el usuario destinatario.');
      return;
    }
    if (!supabaseConfigured) {
      setPlatformNoticesError('Conecta Supabase para guardar avisos de plataforma.');
      return;
    }
    setPlatformNoticeSaving(true);
    setPlatformNoticesError('');
    try {
      const noticeScopeValue = noticeScope === 'tenant'
        ? 'barbershop'
        : noticeScope === 'user'
          ? 'user'
          : 'all';
      const { data, error } = await supabase
        .from('platform_notices')
        .insert({
          title: noticeTitle.trim(),
          message: noticeMessage.trim(),
          level: noticeLevel,
          scope: noticeScopeValue,
          target_scope: noticeScope,
          target_tenant_id: noticeScope === 'tenant' ? noticeTenantId : null,
          target_user_id: noticeScope === 'user' ? noticeUserId : null,
          is_active: true
        })
        .select('*')
        .single();
      if (error) throw error;
      setPlatformNotices(current => [data, ...current]);
      setNoticeTitle('');
      setNoticeMessage('');
    } catch (error) {
      setPlatformNoticesError(error.message || 'No se pudo crear el aviso.');
    } finally {
      setPlatformNoticeSaving(false);
    }
  };

  const togglePlatformNotice = async (notice) => {
    setPlatformNoticeSaving(true);
    setPlatformNoticesError('');
    try {
      const { data, error } = await supabase
        .from('platform_notices')
        .update({ is_active: !notice.is_active })
        .eq('id', notice.id)
        .select('id,is_active')
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('No se encontró el aviso para actualizar.');
      setPlatformNotices(current => current.map(item => item.id === notice.id
        ? { ...item, is_active: data.is_active }
        : item));
    } catch (error) {
      setPlatformNoticesError(error.message || 'No se pudo actualizar el aviso.');
    } finally {
      setPlatformNoticeSaving(false);
    }
  };

  const deletePlatformNotice = async (notice) => {
    setPlatformNoticeSaving(true);
    setPlatformNoticesError('');
    try {
      const { data, error } = await supabase
        .from('platform_notices')
        .delete()
        .eq('id', notice.id)
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('No se encontró el aviso para eliminar.');
      setPlatformNotices(current => current.filter(item => item.id !== notice.id));
    } catch (error) {
      setPlatformNoticesError(error.message || 'No se pudo eliminar el aviso.');
    } finally {
      setPlatformNoticeSaving(false);
    }
  };

  useEffect(() => {
    if (!supabaseConfigured) return undefined;
    const requestId = ++platformSettingsRequest.current;
    fetch('/api/public/settings')
      .then(async response => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'No se pudo cargar la configuración de plataforma.');
        return result.settings;
      })
      .then(settings => {
        if (requestId !== platformSettingsRequest.current) return;
        guardarConfiguracionPlataforma(settings);
        setNombrePlataforma(settings.platform_name);
        setWhatsapp(settings.support_whatsapp);
        setPlatformSettingsError('');
      })
      .catch(error => {
        if (requestId === platformSettingsRequest.current) {
          setPlatformSettingsError(error.message || 'No se pudo cargar la configuración de plataforma.');
        }
      });
    return () => {
      platformSettingsRequest.current += 1;
    };
  }, [guardarConfiguracionPlataforma, setPlatformSettingsError]);

  useEffect(() => {
    if (!supabaseConfigured) {
      setSystemSettingsLoading(false);
      return undefined;
    }

    let active = true;
    setSystemSettingsLoading(true);
    supabase
      .from('system_settings')
      .select('auto_cleanup_enabled,production_shield_enabled,retention_months,last_cleanup_at')
      .eq('id', 1)
      .maybeSingle()
      .then(({ data, error }) => {
        if (error) throw error;
        if (!data) throw new Error('No se encontró la fila de configuración del sistema.');
        if (active) {
          setSystemSettings(data);
          setSystemSettingsError('');
        }
      })
      .catch(error => {
        if (active) setSystemSettingsError(error.message || 'No se pudo cargar la limpieza automática.');
      })
      .finally(() => {
        if (active) setSystemSettingsLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const generarCodigoUnico = (prefijo) => {
    const codigosExistentes = new Set(
      [...tenants, ...perfilesIndependientes].map(cuenta => String(cuenta.codigoPublico || cuenta.id).toLowerCase())
    );
    let codigo;
    do {
      codigo = `${prefijo}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    } while (codigosExistentes.has(codigo.toLowerCase()));
    return codigo;
  };

  const applySaasPlanToForm = (role, planId) => {
    const plan = saasPlans.find(item => String(item.id) === String(planId));
    if (!plan) {
      if (role === 'barbershop') setNewTenantSaasPlanId('');
      else setNewIndependentSaasPlanId('');
      return;
    }
    const subscriptionPlan = { kind: 'preset', days: Number(plan.duration_days) };
    const components = getSaasPlanComponents(plan, role);
    if (role === 'barbershop') {
      setNewTenantSaasPlanId(String(plan.id));
      setNewTenantPlan(subscriptionPlan);
      setNewTenantMaxBarbers(Number(plan.max_barbers) || 4);
      setNewTenantPriceCop(Number(plan.price_cop) || 0);
      setNewTenantFeatureModules(components.modules);
      setNewTenantShowPlanInfo(true);
    } else {
      setNewIndependentSaasPlanId(String(plan.id));
      setNewIndependentPlan(subscriptionPlan);
      setNewIndependentMaxBarbers(Number(plan.max_barbers) || 1);
      setNewIndependentPriceCop(Number(plan.price_cop) || 0);
      setNewIndependentFeatureModules(components.modules);
      setNewIndependentShowPlanInfo(true);
      setNewIndependentSuppliesEnabled(components.suppliesEnabled);
    }
  };

  const persistAccountMembership = async (account, kind, values) => {
    const defaultBarberLimit = kind === 'tenant' ? 4 : 1;
    const maxBarbers = values.maxBarbers === undefined ? defaultBarberLimit : Number(values.maxBarbers);
    const priceCop = values.priceCop === undefined ? 0 : Number(values.priceCop);
    const hasQuickTurnSetting = values.quickTurnEnabled !== undefined || values.modules?.quickTurn !== undefined;
    const quickTurnEnabled = values.quickTurnEnabled !== undefined
      ? values.quickTurnEnabled === true
      : getSaasModuleState(values.modules, 'quickTurn') === 'active';
    if (!Number.isInteger(maxBarbers) || maxBarbers < 1
      || String(values.priceCop).trim() === ''
      || !Number.isFinite(priceCop) || priceCop < 0
      || !['basic', 'full'].includes(values.uiMode)
      || !['premium', 'basic', 'personal'].includes(values.profile)
    ) {
      throw new Error('El cupo, precio o modo de interfaz de la membresía no es válido.');
    }
    const membershipSettings = {
      maxBarbers,
      priceCop,
      showPlanInfo: Boolean(values.showPlanInfo),
      uiMode: values.uiMode,
      profile: values.profile,
      modules: normalizeSaasModules(values.modules, true),
      saasPlanId: values.planId || '',
      saasPlanName: values.planName || '',
      ...(kind === 'independent' ? {
        independentSuppliesEnabled: values.independentSuppliesEnabled === true
      } : {})
    };
    const tenantId = kind === 'tenant' ? account.id : (account.sedeId || account.id);
    const currentTenant = tenants.find(item => item.id === tenantId);
    const currentAppSettings = currentTenant?.app_settings || account.app_settings || {};
    let appSettings = {
      ...currentAppSettings,
      saasMembership: {
        ...(currentAppSettings.saasMembership || {}),
        ...membershipSettings
      }
    };
    let savedQuickTurnEnabled = quickTurnEnabled;
    if (supabaseConfigured) {
      const tenantUpdate = {
        app_settings: appSettings,
        ...(hasQuickTurnSetting ? { quick_turn_enabled: quickTurnEnabled } : {})
      };
      const { data, error } = await supabase
        .from('tenants')
        .update(tenantUpdate)
        .eq('id', tenantId)
        .select('id,app_settings,quick_turn_enabled')
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('No se encontró la sede para guardar la membresía.');
      if (data.app_settings) appSettings = data.app_settings;
      if (hasQuickTurnSetting) savedQuickTurnEnabled = data.quick_turn_enabled === true;
    }

    const updated = {
      ...account,
      app_settings: appSettings,
      ...membershipSettings,
      membershipProfile: membershipSettings.profile,
      modules: membershipSettings.modules,
      membershipPlanName: membershipSettings.saasPlanName,
      ...(hasQuickTurnSetting ? { quick_turn_enabled: savedQuickTurnEnabled } : {})
    };
    if (kind === 'tenant') {
      setTenants(current => current.map(item => item.id === account.id ? updated : item));
    } else {
      setPerfilesIndependientes(current => current.map(item => item.id === account.id ? updated : item));
      setTenants(current => current.map(item => item.id === tenantId
        ? {
          ...item,
          app_settings: appSettings,
          ...membershipSettings,
          membershipProfile: membershipSettings.profile,
          modules: membershipSettings.modules,
          ...(hasQuickTurnSetting ? { quick_turn_enabled: savedQuickTurnEnabled } : {})
        }
        : item));
    }
  };

  const iniciarEdicionMembresia = (account, kind) => {
    setEditMembershipTargetId(account.id);
    setEditMembershipTargetKind(kind);
    setEditMembershipPlanId(account.saasPlanId || '');
    setEditMembershipPlanName(account.membershipPlanName || '');
    setEditMembershipProfile(account.membershipProfile || (account.uiMode === 'basic' ? 'basic' : 'personal'));
    setEditMembershipUiMode(account.uiMode === 'basic' ? 'basic' : 'full');
    setEditMembershipMaxBarbers(Number(account.maxBarbers) || (kind === 'tenant' ? 4 : 1));
    setEditMembershipPriceCop(Number(account.priceCop) || 0);
    setEditMembershipShowPlanInfo(Boolean(account.showPlanInfo));
    setEditMembershipFeatureModules(getAccountSaasModules(account));
    setEditMembershipQuickTurnEnabled(account.quick_turn_enabled === true);
    setEditMembershipIndependentSuppliesEnabled(account.independentSuppliesEnabled === true);
  };

  const applySaasPlanToMembershipEditor = (kind, planId) => {
    const plan = saasPlans.find(item => String(item.id) === String(planId));
    setEditMembershipPlanId(planId);
    setEditMembershipPlanName(plan?.name || '');
    if (!plan) return;
    const components = getSaasPlanComponents(plan, kind === 'tenant' ? 'barbershop' : 'independent');
    const profile = components.profile || 'personal';
    setEditMembershipProfile(profile);
    setEditMembershipUiMode(components.uiMode || 'full');
    setEditMembershipMaxBarbers(Number(plan.max_barbers) || (kind === 'tenant' ? 4 : 1));
    setEditMembershipPriceCop(Number(plan.price_cop) || 0);
    setEditMembershipFeatureModules(components.modules);
    setEditMembershipQuickTurnEnabled(getSaasModuleState(components.modules, 'quickTurn') === 'active');
    setEditMembershipShowPlanInfo(true);
    if (kind === 'independent') {
      setEditMembershipIndependentSuppliesEnabled(components.suppliesEnabled);
    }
  };

  const applySaasProfileToMembershipEditor = (kind, profile) => {
    const defaults = getSaasProfileDefaults(profile, kind === 'tenant' ? 'barbershop' : 'independent');
    setEditMembershipProfile(profile);
    setEditMembershipUiMode(defaults.uiMode);
    setEditMembershipFeatureModules(defaults.modules);
    setEditMembershipQuickTurnEnabled(getSaasModuleState(defaults.modules, 'quickTurn') === 'active');
    if (kind === 'independent') {
      setEditMembershipIndependentSuppliesEnabled(defaults.suppliesEnabled);
    }
  };

  const guardarEdicionMembresia = async (event, account, kind) => {
    event.preventDefault();
    const previous = {
      maxBarbers: Number(account.maxBarbers) || (kind === 'tenant' ? 4 : 1),
      priceCop: Number(account.priceCop) || 0,
      showPlanInfo: Boolean(account.showPlanInfo),
      uiMode: account.uiMode === 'basic' ? 'basic' : 'full',
      profile: account.membershipProfile || (account.uiMode === 'basic' ? 'basic' : 'personal'),
      modules: getAccountSaasModules(account),
      quickTurnEnabled: account.quick_turn_enabled === true,
      planId: account.saasPlanId || '',
      planName: account.membershipPlanName || '',
      ...(kind === 'independent' ? {
        independentSuppliesEnabled: account.independentSuppliesEnabled === true
      } : {})
    };
    const selectedPlan = saasPlans.find(item => String(item.id) === String(editMembershipPlanId));
    const next = {
      maxBarbers: Number(editMembershipMaxBarbers),
      priceCop: Number(editMembershipPriceCop),
      showPlanInfo: editMembershipShowPlanInfo,
      uiMode: editMembershipUiMode,
      profile: editMembershipProfile,
      modules: editMembershipFeatureModules,
      quickTurnEnabled: editMembershipQuickTurnEnabled,
      planId: editMembershipPlanId,
      planName: selectedPlan?.name || editMembershipPlanName,
      ...(kind === 'independent' ? {
        independentSuppliesEnabled: editMembershipIndependentSuppliesEnabled
      } : {})
    };
    if (!Number.isInteger(next.maxBarbers) || next.maxBarbers < 1
      || String(editMembershipPriceCop).trim() === ''
      || !Number.isFinite(next.priceCop) || next.priceCop < 0
    ) {
      alert('El cupo debe ser un entero positivo y el precio no puede ser negativo.');
      return;
    }
    try {
      await persistAccountMembership(account, kind, next);
      setPreviousMembershipConfigs(current => ({ ...current, [`${kind}:${account.id}`]: previous }));
      setEditMembershipTargetId(null);
      alert('La membresía y las preferencias de interfaz se guardaron.');
    } catch (error) {
      alert(error.message || 'No se pudo guardar la membresía.');
    }
  };

  const handleEmergencyMembershipRevert = async (account, kind) => {
    const key = `${kind}:${account.id}`;
    const previous = previousMembershipConfigs[key];
    if (!previous) {
      alert('No hay una transición de membresía anterior disponible para revertir en esta sesión.');
      return;
    }
    if (!window.confirm(`Condición extrema: restaurar la configuración SaaS anterior de "${account.nombreBarberia || account.id}" (plan, cupo, precio y preferencias). No cambiará pausas, alquiler de silla ni bloqueos de acceso. ¿Confirmas?`)) return;
    try {
      await registrarAuditoriaFrontend({
        tenantId: kind === 'tenant' ? account.id : (account.sedeId || account.id),
        actor: { nombre: 'Desarrollador', role: 'developer' },
        actionType: 'emergency_membership_revert',
        details: {
          target_id: account.id,
          target_kind: kind,
          before: {
            max_barbers: account.maxBarbers,
            price_cop: account.priceCop,
            show_plan_info: account.showPlanInfo,
            ui_mode: account.uiMode,
            saas_plan_id: account.saasPlanId
          },
          restored_membership: previous
        }
      });
      await persistAccountMembership(account, kind, previous);
      setPreviousMembershipConfigs(current => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      alert('Configuración SaaS anterior restaurada y registrada en auditoría.');
    } catch (error) {
      alert(`No se pudo completar o auditar la reversión de emergencia: ${error.message}`);
    }
  };

  const handleEmergencyOutOfHoursRevert = async (barber) => {
    if (!barber?.outOfHoursPaused) return;
    if (!barber.authUserId) {
      alert('No se encontró el perfil de Supabase del barbero para revertir la pausa.');
      return;
    }
    if (!window.confirm(`CONDICIÓN EXTREMA: quitar únicamente la pausa por actividad fuera del horario de ${barber.nombre}. No cambiará la silla, pagos, membresía, acceso ni historial. ¿Confirmas?`)) return;
    try {
      if (supabaseConfigured) {
        const { data, error } = await supabase
          .from('user_profiles')
          .update({ out_of_hours_paused: false })
          .eq('id', barber.authUserId)
          .select('id')
          .maybeSingle();
        if (error) throw error;
        if (!data) throw new Error('No se encontró el perfil para revertir la pausa.');
      }
      setBarberos(current => current.map(item => item.id === barber.id
        ? { ...item, outOfHoursPaused: false }
        : item));
      try {
        await registrarAuditoriaFrontend({
          tenantId: barber.sedeId,
          actor: { nombre: 'Desarrollador', role: 'developer' },
          actionType: 'emergency_out_of_hours_revert',
          details: {
            target_id: barber.id,
            target_name: barber.nombre,
            tenant_id: barber.sedeId,
            out_of_hours_paused: false
          }
        });
      } catch (auditError) {
        alert(`La pausa se revirtió, pero no se pudo registrar la auditoría: ${auditError.message}`);
        return;
      }
      alert('La pausa por horario se revirtió y quedó registrada en auditoría.');
    } catch (error) {
      alert(error.message || 'No se pudo revertir la pausa por horario.');
    }
  };

  const updateSelfManagementTimer = async (profile, action) => {
    const profileId = profile?.authUserId
      || profile?.user_id
      || profile?.userId
      || profile?.profile_id
      || profile?.profileId
      || profile?.id;
    if (!profileId) {
      setSelfManagementControlsError('No se pudo identificar el perfil del barbero para configurar la autogestión.');
      return;
    }
    const now = Number(currentTime) || Date.now();
    const previous = profile.barberSelfManagement || readSelfManagementTimer(profileId);
    const next = { ...previous };
    if (action === 'activate') {
      next.enabled = true;
      next.hidden = false;
      next.paused = false;
      next.blocked = false;
      next.startedAt = new Date(now).toISOString();
      next.expiresAt = new Date(now + SELF_MANAGEMENT_TRIAL_MS).toISOString();
      next.remainingMs = SELF_MANAGEMENT_TRIAL_MS;
    } else if (action === 'deactivate') {
      next.enabled = false;
    } else if (action === 'hide') {
      next.hidden = !previous.hidden;
    } else if (action === 'pause') {
      if (previous.paused) {
        const remainingMs = Math.max(0, Number(previous.remainingMs) || 0);
        next.paused = false;
        next.expiresAt = new Date(now + remainingMs).toISOString();
      } else {
        const expiry = previous.expiresAt ? new Date(previous.expiresAt).getTime() : now + SELF_MANAGEMENT_TRIAL_MS;
        next.remainingMs = Math.max(0, expiry - now);
        next.paused = true;
      }
    } else if (action === 'extend') {
      if (previous.paused) {
        next.remainingMs = Math.max(0, Number(previous.remainingMs) || 0) + SELF_MANAGEMENT_TRIAL_MS;
      } else {
        const expiry = previous.expiresAt ? new Date(previous.expiresAt).getTime() : now;
        next.expiresAt = new Date(Math.max(now, expiry) + SELF_MANAGEMENT_TRIAL_MS).toISOString();
      }
    } else if (action === 'block') {
      next.blocked = !previous.blocked;
    }

    try {
      const result = await onSaveProfileFields(profile, { barber_self_management: next });
      setSelfManagementControlsError(result.warning || '');
    } catch (error) {
      setSelfManagementControlsError(`No se pudo guardar el control de autogestión: ${error.message}`);
    }
  };

  const updateSiteSelfManagementTimers = async (tenantId, action) => {
    const linkedProfiles = [
      ...barberos.filter(barber => barber.sedeId === tenantId),
      ...perfilesIndependientes.filter(profile => profile.sedeId === tenantId)
    ];
    if (!linkedProfiles.length) {
      setSelfManagementControlsError('Esta sede todavía no tiene barberos vinculados.');
      return;
    }
    await Promise.all(linkedProfiles.map(profile => updateSelfManagementTimer(profile, action)));
  };

  const getSelfManagementState = (profile) => (
    profile.barberSelfManagement || readSelfManagementTimer(
      profile.authUserId || profile.user_id || profile.userId || profile.profile_id || profile.profileId || profile.id
    )
  );

  const handleSetIndependentWarning = async (profile, value) => {
    setIndependentWarningControlsError('');
    try {
      const result = await onSaveProfileFields(profile, { independent_warning_until: value });
      setIndependentWarningControlsError(result.warning || '');
    } catch (error) {
      setIndependentWarningControlsError(error.message || 'No se pudo actualizar el aviso independiente.');
    }
  };

  const handleEmergencyIndependentWarningRevert = async (profile) => {
    if (!profile.independentWarningUntil) return;
    if (!window.confirm(`Condición extrema: quitar únicamente el aviso de transición de ${profile.nombre || profile.username || 'este barbero'} y restaurar el acceso afectado por ese aviso. No cambiará la pausa fuera de horario, el pago de silla ni otros bloqueos. ¿Confirmas?`)) return;
    setIndependentWarningControlsError('');
    try {
      const result = await onSaveProfileFields(profile, { independent_warning_until: null });
      await registrarAuditoriaFrontend({
        tenantId: profile.sedeId,
        actor: { nombre: 'Desarrollador', role: 'developer' },
        actionType: 'emergency_independent_warning_revert',
        details: {
          target_id: profile.id,
          target_name: profile.nombre,
          independent_warning_until: null,
          local_only_warning: Boolean(result.warning)
        }
      });
      setIndependentWarningControlsError(result.warning || '');
      alert('El aviso independiente se quitó sin modificar otros estados y la reversión quedó registrada.');
    } catch (error) {
      setIndependentWarningControlsError(error.message || 'No se pudo revertir el aviso independiente.');
    }
  };

  const handleSetIndependentChairRent = async (profile, enabled) => {
    try {
      const result = await onSaveProfileFields(profile, { show_chair_rent: enabled });
      if (result.warning) alert(result.warning);
    } catch (error) {
      alert(error.message || 'No se pudo actualizar la opción de alquiler de puesto.');
    }
  };

  const handleSetIndependentSupplies = async (profile, enabled) => {
    try {
      await persistAccountMembership(profile, 'independent', {
        maxBarbers: Number(profile.maxBarbers) || 1,
        priceCop: Number(profile.priceCop) || 0,
        showPlanInfo: Boolean(profile.showPlanInfo),
        uiMode: profile.uiMode === 'basic' ? 'basic' : 'full',
        profile: profile.membershipProfile || (profile.uiMode === 'basic' ? 'basic' : 'personal'),
        modules: getAccountSaasModules(profile),
        planId: profile.saasPlanId || '',
        planName: profile.membershipPlanName || '',
        independentSuppliesEnabled: enabled
      });
    } catch (error) {
      alert(error.message || 'No se pudo actualizar el espacio de insumos del perfil independiente.');
    }
  };

  const handleCreateSaasPlan = async (event) => {
    event.preventDefault();
    const durationDays = Number(newSaasPlan.duration_days);
    const maxBarbers = Number(newSaasPlan.max_barbers);
    const priceCop = Number(newSaasPlan.price_cop);
    if (!newSaasPlan.name.trim() || !Number.isInteger(durationDays) || durationDays < 1
      || !Number.isInteger(maxBarbers) || maxBarbers < 1 || !Number.isFinite(priceCop) || priceCop < 0
    ) {
      alert('Completa un nombre y valores válidos de duración, cupo y precio.');
      return;
    }
    setSaasPlanSaving(true);
    setSaasPlansError('');
    try {
      const planValues = {
        name: newSaasPlan.name.trim(),
        target_role: newSaasPlan.target_role,
        duration_days: durationDays,
        max_barbers: maxBarbers,
        price_cop: priceCop,
        components: saasPlanComponentsForForm
      };
      const planQuery = editingSaasPlanId
        ? supabase.from('saas_plans').update(planValues).eq('id', editingSaasPlanId)
        : supabase.from('saas_plans').insert(planValues);
      const { data, error } = await planQuery
        .select('id,name,target_role,duration_days,max_barbers,price_cop,components')
        .single();
      if (error) throw error;
      setSaasPlans(current => [
        ...current.filter(plan => String(plan.id) !== String(data.id)),
        data
      ].sort((a, b) => a.name.localeCompare(b.name, 'es')));
      setEditingSaasPlanId(null);
      setNewSaasPlan({
        name: '',
        target_role: 'barbershop',
        profile: 'basic',
        duration_days: 30,
        max_barbers: 4,
        price_cop: 0,
        components: null
      });
    } catch (error) {
      setSaasPlansError(error.message || 'No se pudo guardar el plan SaaS.');
    } finally {
      setSaasPlanSaving(false);
    }
  };

  const handleEditSaasPlan = plan => {
    const components = getSaasPlanComponents(plan, plan.target_role);
    setEditingSaasPlanId(plan.id);
    setNewSaasPlan({
      name: plan.name,
      target_role: plan.target_role,
      profile: components.profile || 'personal',
      duration_days: plan.duration_days,
      max_barbers: plan.max_barbers,
      price_cop: plan.price_cop,
      components: {
        profile: components.profile || 'personal',
        modules: components.modules,
        suppliesEnabled: components.suppliesEnabled
      }
    });
    setSaasPlansError('');
  };

  const handleCancelSaasPlanEdit = () => {
    setEditingSaasPlanId(null);
    setNewSaasPlan({
      name: '',
      target_role: 'barbershop',
      profile: 'basic',
      duration_days: 30,
      max_barbers: 4,
      price_cop: 0,
      components: null
    });
  };

  const handleDeleteSaasPlan = async (plan) => {
    if (!window.confirm(`¿Eliminar el plan "${plan.name}" del catálogo privado? Las membresías ya asignadas no se modificarán.`)) return;
    setSaasPlanSaving(true);
    try {
      const { error } = await supabase.from('saas_plans').delete().eq('id', plan.id);
      if (error) throw error;
      setSaasPlans(current => current.filter(item => item.id !== plan.id));
      if (String(editingSaasPlanId) === String(plan.id)) handleCancelSaasPlanEdit();
    } catch (error) {
      setSaasPlansError(error.message || 'No se pudo eliminar el plan SaaS.');
    } finally {
      setSaasPlanSaving(false);
    }
  };

  const handleWhatsappSave = async (e) => {
    e.preventDefault();
    const nombreGuardado = nombrePlataforma.trim() || 'GOL CUT BARBER';
    if (supabaseConfigured) {
      try {
        const result = await requestStaffApi('/api/platform/settings', {
          method: 'PATCH',
          body: JSON.stringify({
            platformName: nombreGuardado,
            supportWhatsapp: whatsapp.trim(),
            renewalMessage: devConfig?.mensajeRenovacion || 'Hola, deseo solicitar soporte y activar mi cuenta.'
          })
        });
        platformSettingsRequest.current += 1;
        guardarConfiguracionPlataforma(result.settings);
        setNombrePlataforma(result.settings.platform_name);
        setWhatsapp(result.settings.support_whatsapp);
        setPlatformSettingsError('');
        alert('¡Nombre global y WhatsApp de soporte actualizados para toda la plataforma!');
        return;
      } catch (error) {
        alert(error.message);
        return;
      }
    }
    setNombrePlataforma(nombreGuardado);
    setDevConfig({ ...devConfig, nombrePlataforma: nombreGuardado, whatsappSoporte: whatsapp.trim() });
    alert('¡Nombre de plataforma y WhatsApp de soporte actualizados!');
  };

  const handleManualCleanup = async () => {
    if (!window.confirm('¿Ejecutar ahora la limpieza de citas antiguas según la retención configurada?')) return;

    setCleanupRunning(true);
    try {
      await requestStaffApi('/api/dev/run-cleanup', { method: 'POST' });
      const { data, error } = await supabase
        .from('system_settings')
        .select('auto_cleanup_enabled,production_shield_enabled,retention_months,last_cleanup_at')
        .eq('id', 1)
        .maybeSingle();
      if (error) {
        setSystemSettingsError(error.message || 'No se pudo actualizar la fecha de última ejecución.');
      } else if (data) {
        setSystemSettings(data);
        setSystemSettingsError('');
      }
      alert('La limpieza manual se ejecutó correctamente.');
    } catch (error) {
      alert(error.message || 'No se pudo ejecutar la limpieza manual.');
    } finally {
      setCleanupRunning(false);
    }
  };

  const handleToggleAutomaticCleanup = async () => {
    const enabled = !systemSettings.auto_cleanup_enabled;
    if (enabled && !window.confirm(
      `Al activarla, la limpieza correrá el día 1 de enero, abril, julio y octubre a las 02:00. Eliminará registros con más de ${systemSettings.retention_months} meses y conservará los totales financieros consolidados. ¿Deseas continuar?`
    )) return;

    setSystemSettingsSaving(true);
    setSystemSettingsError('');
    try {
      const { data, error } = await supabase
        .from('system_settings')
        .update({ auto_cleanup_enabled: enabled })
        .eq('id', 1)
        .select('auto_cleanup_enabled,production_shield_enabled,retention_months,last_cleanup_at')
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('No se encontró la fila de configuración del sistema.');
      setSystemSettings(data);
    } catch (error) {
      setSystemSettingsError(error.message || 'No se pudo guardar la configuración de limpieza.');
    } finally {
      setSystemSettingsSaving(false);
    }
  };

  const handleToggleProductionShield = async () => {
    const enabled = !systemSettings.production_shield_enabled;
    if (enabled && !window.confirm(
      'Al activar el Escudo, se limitarán más las reservas públicas, se ocultarán datos internos en consultas por código y la creación de sedes exigirá el origen APP_ORIGIN configurado. ¿Deseas continuar?'
    )) return;

    setSystemSettingsSaving(true);
    setSystemSettingsError('');
    try {
      const { data, error } = await supabase
        .from('system_settings')
        .update({ production_shield_enabled: enabled })
        .eq('id', 1)
        .select('auto_cleanup_enabled,production_shield_enabled,retention_months,last_cleanup_at')
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('No se encontró la fila de configuración del sistema.');
      setSystemSettings(data);
    } catch (error) {
      setSystemSettingsError(error.message || 'No se pudo cambiar el Escudo de Producción.');
    } finally {
      setSystemSettingsSaving(false);
    }
  };

  const handleGlobalAccountStatus = async (account) => {
    const activate = !account.active;
    if (activate && account.kind === 'barber') {
      const ownerTenant = tenants.find(tenant => tenant.id === account.tenantId);
      const maxBarbers = Number(ownerTenant?.maxBarbers) || 4;
      const activeCount = barberos.filter(barber => (
        barber.sedeId === account.tenantId
        && barber.id !== account.id
        && barber.active !== false
        && !barber.accessDisabled
        && !barber.accessBlocked
      )).length;
      if (activeCount >= maxBarbers) {
        const message = `Tu membresía actual incluye hasta ${maxBarbers} barberos. Contacta al desarrollador para ampliar tu plan.`;
        alert(message);
        try {
          await registrarAuditoriaFrontend({
            tenantId: account.tenantId,
            actor: { nombre: 'Desarrollador', role: 'developer' },
            actionType: 'barber_limit_reactivation_rejected',
            details: {
              target_id: account.id,
              target_name: account.name,
              max_barbers: maxBarbers,
              active_barbers: activeCount
            }
          });
        } catch (error) {
          alert(`No se pudo registrar el evento de cupo en auditoría: ${error.message}`);
        }
        return;
      }
    }
    const accountProfile = {
      ...account.source,
      authUserId: account.userId || account.source?.authUserId,
      id: account.id,
      entityId: account.kind === 'tenant' || account.source?.esBarberoAdministrador
        ? account.tenantId
        : account.id,
      bookingEntityId: account.id,
      tenantId: account.tenantId,
      sedeId: account.tenantId,
      kind: account.kind,
      role: account.kind === 'tenant'
        ? 'admin'
        : account.kind === 'independent'
          ? 'independent'
          : account.source?.esBarberoAdministrador ? 'admin' : 'barber'
    };
    const accountProfileId = supabaseConfigured && account.kind !== 'tenant'
      ? await ensureSupabaseProfileId(accountProfile)
      : account.userId || account.source?.authUserId;
    const updateAccountAccess = async (action) => {
      if (!accountProfileId) return;
      if (supabaseConfigured) {
        await requestStaffApi('/api/staff/credentials', {
          method: 'PATCH',
          body: JSON.stringify({ userId: accountProfileId, action })
        });
      }
      const accessDisabled = action === 'revoke';
      setTenants(current => current.map(item => (
        item.authUserId === accountProfileId || (account.kind === 'tenant' && item.id === account.tenantId)
          ? { ...item, accessDisabled }
          : item
      )));
      setBarberos(current => current.map(item => (
        item.authUserId === accountProfileId || (account.kind === 'barber' && item.id === account.id)
          ? { ...item, accessDisabled }
          : item
      )));
      setPerfilesIndependientes(current => current.map(item => (
        item.authUserId === accountProfileId || (account.kind === 'independent' && item.id === account.id)
          ? { ...item, accessDisabled }
          : item
      )));
    };
    const updateTenant = async (updates) => {
      const updatedTenant = await actualizarTenantServidor(account.tenantId, updates);
      const next = {};
      if (updates.licenseStatus !== undefined) {
        next.estadoLicencia = updates.licenseStatus === 'active' ? 'Activa' : 'Pausada (Vencida)';
      }
      if (updates.developerBlocked !== undefined) next.bloqueadoDesarrollador = updates.developerBlocked;
      if (updatedTenant) {
        next.expiresAt = updatedTenant.expires_at || null;
        next.isIndefinite = Boolean(updatedTenant.is_indefinite);
      }
      setTenants(current => current.map(item => item.id === account.tenantId ? { ...item, ...next } : item));
      setPerfilesIndependientes(current => current.map(item => item.id === account.tenantId ? { ...item, ...next } : item));
    };
    const updateEntity = async (accessBlocked) => {
      const result = supabaseConfigured
        ? await requestStaffApi('/api/staff/update', {
          method: 'PATCH',
          body: JSON.stringify({ entityId: account.id, accessBlocked })
        })
        : null;
      const entity = result?.entity || {
        active: !accessBlocked,
        access_blocked: accessBlocked
      };
      const next = {
        active: entity.active,
        pausado: !entity.active,
        accessBlocked: entity.access_blocked,
        expiresAt: entity.expires_at || account.source.expiresAt,
        isIndefinite: entity.is_indefinite ?? account.source.isIndefinite,
        isLocked: Boolean(entity.access_blocked) || cicloDePagoVencido({
          expiresAt: entity.expires_at || account.source.expiresAt,
          isIndefinite: entity.is_indefinite ?? account.source.isIndefinite
        }, currentTime)
      };
      setBarberos(current => current.map(item => item.id === account.id ? { ...item, ...next } : item));
      setPerfilesIndependientes(current => current.map(item => item.id === account.id ? { ...item, ...next } : item));
    };

    if (activate) {
      if (account.kind === 'tenant' || account.kind === 'independent') {
        await updateTenant({ licenseStatus: 'active', developerBlocked: false });
      }
      if (account.kind === 'barber' || account.kind === 'independent') {
        await updateEntity(false);
      }
      if (account.accessDisabled) await updateAccountAccess('activate');
      return;
    }

    await updateAccountAccess('revoke');
    if (account.kind === 'barber' || account.kind === 'independent') {
      await updateEntity(true);
    }
    if (account.kind === 'tenant' || account.kind === 'independent') {
      await updateTenant({ licenseStatus: 'paused' });
    }
  };

  const handleManualAccountLock = async (account, locked) => {
    const targetKind = account.kind === 'tenant' ? 'tenant' : 'booking_entity';
    const savingKey = `${targetKind}:${account.id}`;
    setManualAccountLockBusyKey(savingKey);
    try {
      let result;
      if (supabaseConfigured) {
        const updateAccessCredential = action => requestStaffApi('/api/staff/credentials', {
          method: 'PATCH',
          body: JSON.stringify({ userId: account.userId, action })
        });
        if (locked) {
          await updateAccessCredential('revoke');
          try {
            result = await updateManualAccountLock(supabase, {
              targetKind,
              targetId: account.id,
              userId: account.userId,
              locked,
              now: new Date(currentTime)
            });
          } catch (error) {
            try {
              await updateAccessCredential('activate');
            } catch (rollbackError) {
              throw new Error(`No se pudo completar el bloqueo (${error.message}) ni restaurar el acceso (${rollbackError.message}).`);
            }
            throw error;
          }
        } else {
          result = await updateManualAccountLock(supabase, {
            targetKind,
            targetId: account.id,
            userId: account.userId,
            locked,
            now: new Date(currentTime)
          });
          try {
            await updateAccessCredential('activate');
          } catch (error) {
            try {
              await updateManualAccountLock(supabase, {
                targetKind,
                targetId: account.id,
                userId: account.userId,
                locked: true,
                now: new Date(currentTime)
              });
            } catch (rollbackError) {
              throw new Error(`No se pudo reactivar la cuenta (${error.message}) ni restaurar su bloqueo (${rollbackError.message}).`);
            }
            throw error;
          }
        }
      } else {
        result = {
          profile: { id: account.userId, disabled_at: locked ? new Date(currentTime).toISOString() : null },
          entity: targetKind === 'booking_entity'
            ? { id: account.id, user_id: account.userId, access_blocked: locked }
            : null
        };
      }
      const accessDisabled = Boolean(result.profile.disabled_at);
      const accessBlocked = result.entity?.access_blocked ?? locked;

      setTenants(current => current.map(tenant => (
        tenant.authUserId === account.userId || (targetKind === 'tenant' && tenant.id === account.id)
          ? {
            ...tenant,
            accessDisabled,
            autoSubscriptionLocked: evaluateAutoSubscriptionLock(tenant, platformDeveloperConfig, currentTime)
          }
          : tenant
      )));
      setBarberos(current => current.map(barber => (
        barber.authUserId === account.userId || (targetKind === 'booking_entity' && barber.id === account.id)
          ? {
            ...barber,
            accessDisabled,
            autoSubscriptionLocked: evaluateAutoSubscriptionLock(barber, platformDeveloperConfig, currentTime),
            ...(targetKind === 'booking_entity' ? { accessBlocked } : {})
          }
          : barber
      )));
      setPerfilesIndependientes(current => current.map(profile => (
        profile.authUserId === account.userId || (targetKind === 'booking_entity' && profile.id === account.id)
          ? {
            ...profile,
            accessDisabled,
            autoSubscriptionLocked: evaluateAutoSubscriptionLock(profile, platformDeveloperConfig, currentTime),
            ...(targetKind === 'booking_entity' ? { accessBlocked } : {})
          }
          : profile
      )));
    } finally {
      setManualAccountLockBusyKey('');
    }
  };

  const toggleManualLockFromDeveloperCard = async (account, locked) => {
    try {
      await handleManualAccountLock(account, locked);
    } catch (error) {
      alert(error.message || 'No se pudo actualizar el bloqueo manual de la cuenta.');
    }
  };

  const handleDeveloperAccountVisibility = async (profile, visible) => {
    setDeveloperVisibilitySavingId(profile.id);
    try {
      if (!onToggleDeveloperAccount) throw new Error('No está disponible el ajuste de visibilidad de la cuenta del desarrollador.');
      await onToggleDeveloperAccount(profile, visible);
    } catch (error) {
      alert(error.message || 'No se pudo guardar la visibilidad de la cuenta del desarrollador.');
    } finally {
      setDeveloperVisibilitySavingId('');
    }
  };

  const handleToggleAutoExpirationExempt = async (account, exempt) => {
    if (!supabaseConfigured || !supabase) throw new Error('Conecta Supabase para guardar la exención.');
    const table = account.kind === 'tenant' ? 'tenants' : 'booking_entities';
    const { data, error } = await supabase
      .from(table)
      .update({ auto_expiration_exempt: exempt })
      .eq('id', account.id)
      .select('id,auto_expiration_exempt')
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('No se encontró la cuenta para actualizar su exención.');

    const updateAccount = item => item.id === account.id
      ? { ...item, auto_expiration_exempt: data.auto_expiration_exempt }
      : item;
    if (account.kind === 'tenant') setTenants(current => current.map(updateAccount));
    else setPerfilesIndependientes(current => current.map(updateAccount));
  };

  const handleRenewSubscription = async (account, plan) => {
    if (supabaseConfigured && !platformDeveloperConfig) {
      throw new Error('No se pudo verificar el modo seguro; la renovación quedó bloqueada.');
    }
    assertPlatformBillingAllowed(platformDeveloperConfig);
    const subscriptionPatch = {
      subscriptionDays: plan.subscriptionDays,
      isIndefinite: plan.isIndefinite
    };
    const now = new Date(currentTime);
    const expiresAt = plan.isIndefinite
      ? null
      : new Date(now.getTime() + Number(plan.subscriptionDays) * DAY_MS).toISOString();
    const tenantId = account.kind === 'tenant' ? account.id : (account.sedeId || account.tenantId);
    const currentTenant = tenants.find(item => item.id === tenantId);
    const currentAppSettings = currentTenant?.app_settings || {};
    const membershipSettings = account.kind !== 'barber' && plan.maxBarbers !== undefined
      ? {
        maxBarbers: Number(plan.maxBarbers),
        priceCop: Number(plan.priceCop) || 0,
        showPlanInfo: Boolean(account.source.showPlanInfo),
        uiMode: 'full',
        modules: normalizeSaasModules(plan.modules || account.source.modules, true),
        saasPlanId: plan.saasPlanId || '',
        saasPlanName: plan.saasPlanName || ''
      }
      : null;
    const appSettings = membershipSettings
      ? {
        ...currentAppSettings,
        saasMembership: {
          ...(currentAppSettings.saasMembership || {}),
          ...membershipSettings
        }
      }
      : currentAppSettings;
    let updatedEntity;
    let updatedTenant;

    if (supabaseConfigured && account.kind === 'barber') {
      const result = await requestStaffApi('/api/staff/update', {
        method: 'PATCH',
        body: JSON.stringify({ entityId: account.id, ...subscriptionPatch })
      });
      updatedEntity = result.entity;
    } else if (supabaseConfigured && ['tenant', 'independent'].includes(account.kind)) {
      if (account.kind === 'independent') {
        const { data, error } = await supabase
          .from('booking_entities')
          .update({
            expires_at: expiresAt,
            subscription_expires_at: expiresAt,
            is_indefinite: plan.isIndefinite === true
          })
          .eq('id', account.id)
          .select('id,expires_at,subscription_expires_at,is_indefinite')
          .maybeSingle();
        if (error) throw error;
        if (!data) throw new Error('No se encontró el perfil independiente para guardar la vigencia.');
        updatedEntity = data;
      }

      try {
        const { data, error } = await supabase
          .from('tenants')
          .update({
            app_settings: appSettings,
            expires_at: expiresAt,
            subscription_expires_at: expiresAt,
            is_indefinite: plan.isIndefinite === true,
            license_status: account.source.estadoLicencia === 'Activa' ? 'active' : 'paused',
            quick_turn_enabled: plan.quickTurnEnabled === true
          })
          .eq('id', account.tenantId)
          .select('id,app_settings,expires_at,subscription_expires_at,is_indefinite,license_status,quick_turn_enabled')
          .maybeSingle();
        if (error) throw error;
        if (!data) throw new Error('No se encontró la sede para guardar la renovación.');
        updatedTenant = data;
      } catch (tenantError) {
        if (updatedEntity) {
          const { error: rollbackError } = await supabase
            .from('booking_entities')
            .update({
              expires_at: account.source.expiresAt ?? null,
              subscription_expires_at: account.source.subscription_expires_at ?? null,
              is_indefinite: account.source.isIndefinite === true
            })
            .eq('id', account.id);
          if (rollbackError) {
            throw new Error(`No se guardó la renovación de la sede (${tenantError.message}), y tampoco se pudo restaurar la vigencia independiente (${rollbackError.message}).`);
          }
        }
        throw tenantError;
      }
    }

    const savedExpiresAt = updatedEntity?.expires_at
      ?? updatedTenant?.expires_at
      ?? expiresAt;
    const savedIsIndefinite = updatedEntity?.is_indefinite
      ?? updatedTenant?.is_indefinite
      ?? plan.isIndefinite;
    const updateAccount = item => ({
      ...item,
      expiresAt: savedExpiresAt,
      subscription_expires_at: savedExpiresAt,
      autoSubscriptionLocked: false,
      isIndefinite: savedIsIndefinite,
      ...(account.kind !== 'barber' ? {
        app_settings: updatedTenant?.app_settings || appSettings,
        ...(membershipSettings || {}),
        modules: membershipSettings?.modules || item.modules,
        membershipPlanName: membershipSettings?.saasPlanName
          || item.membershipPlanName
          || '',
        estadoLicencia: updatedTenant
          ? (updatedTenant.license_status === 'active' ? 'Activa' : 'Pausada')
          : account.source.estadoLicencia,
        auto_expiration_exempt: account.source.auto_expiration_exempt === true,
        quick_turn_enabled: updatedTenant
          ? updatedTenant.quick_turn_enabled === true
          : plan.quickTurnEnabled === true
      } : {}),
      diasRestantes: savedIsIndefinite
        ? null
        : Math.max(0, Math.ceil((new Date(savedExpiresAt).getTime() - currentTime) / DAY_MS))
    });

    if (account.kind === 'tenant') {
      setTenants(current => current.map(item => item.id === account.tenantId ? updateAccount(item) : item));
    } else if (account.kind === 'independent') {
      setPerfilesIndependientes(current => current.map(item => item.id === account.id ? updateAccount(item) : item));
      setTenants(current => current.map(item => item.id === account.tenantId ? updateAccount(item) : item));
    } else {
      setBarberos(current => current.map(item => item.id === account.id ? updateAccount(item) : item));
    }
  };

  const handleHardDeleteAccount = async (account) => {
    const resourceType = account.kind === 'barber'
      ? 'barber'
      : account.kind === 'independent'
        ? 'independent'
        : 'tenant';
    const resourceId = account.kind === 'tenant' ? account.tenantId : account.id;
    const target = `by-resource/${resourceType}/${encodeURIComponent(resourceId)}`;
    await requestStaffApi(`/api/dev/hard-delete-user/${target}`, {
      method: 'DELETE'
    });

    if (account.kind === 'barber') {
      setBarberos(current => current.filter(item => item.id !== account.id));
      setCitas(current => current.filter(appointment => appointment.bookingEntityId !== account.id));
    } else if (account.kind === 'independent') {
      setTenants(current => current.filter(item => item.id !== account.id));
      setPerfilesIndependientes(current => current.filter(item => item.id !== account.id));
      setCitas(current => current.filter(appointment => (
        appointment.bookingEntityId !== account.id && appointment.establecimientoId !== account.id
      )));
    } else {
      setTenants(current => current.filter(item => item.id !== account.tenantId));
      setBarberos(current => current.filter(item => item.sedeId !== account.tenantId));
      setPerfilesIndependientes(current => current.filter(item => (
        item.id !== account.tenantId && item.sedeId !== account.tenantId
      )));
      setCitas(current => current.filter(appointment => appointment.establecimientoId !== account.tenantId));
    }
  };

  const handleRestablecerClaveCuenta = async (e, userId) => {
    e.preventDefault();
    if (nuevaClaveCuenta.length < 8) {
      alert('La nueva contraseña debe tener al menos 8 caracteres.');
      return;
    }
    try {
      const result = await requestStaffApi('/api/staff/credentials', {
        method: 'PATCH',
        body: JSON.stringify({ userId, action: 'reset', password: nuevaClaveCuenta })
      });
      if (result.passwordChangedAt) {
        setTenants(current => current.map(account => account.authUserId === userId
          ? { ...account, passwordChangedAt: result.passwordChangedAt }
          : account));
        setPerfilesIndependientes(current => current.map(account => account.authUserId === userId
          ? { ...account, passwordChangedAt: result.passwordChangedAt }
          : account));
        setBarberos(current => current.map(account => account.authUserId === userId
          ? { ...account, passwordChangedAt: result.passwordChangedAt }
          : account));
      }
      setNuevaClaveCuenta('');
      setCuentaRestableciendoId(null);
      alert('La contraseña se restableció. Por seguridad, la clave anterior no se puede consultar.');
    } catch (error) {
      alert(error.message || 'No se pudo restablecer la contraseña.');
    }
  };

  const handleCambiarAccesoCuenta = async (userId, action) => {
    try {
      await requestStaffApi('/api/staff/credentials', {
        method: 'PATCH',
        body: JSON.stringify({ userId, action })
      });
      const accessDisabled = action === 'revoke';
      setTenants(current => current.map(account => account.authUserId === userId ? { ...account, accessDisabled } : account));
      setPerfilesIndependientes(current => current.map(account => account.authUserId === userId ? { ...account, accessDisabled } : account));
      setBarberos(current => current.map(account => account.authUserId === userId ? { ...account, accessDisabled } : account));
      alert(accessDisabled ? 'El acceso a esta cuenta fue anulado.' : 'El acceso a esta cuenta fue habilitado.');
    } catch (error) {
      alert(error.message || 'No se pudo actualizar el acceso de la cuenta.');
    }
  };

  const handleBloquearIndependiente = async (account) => {
    await toggleManualLockFromDeveloperCard({
      kind: 'independent',
      id: account.id,
      userId: account.authUserId
    }, !Boolean(account.accessBlocked || account.accessDisabled));
  };

  const handleGuardarCredencialesSuperAdmin = (e) => {
    e.preventDefault();
    if (!nuevoSuperUser.trim() || !nuevoSuperPass.trim()) return;
    setSuperAdminCreds({
      username: nuevoSuperUser.trim().toLowerCase(),
      password: nuevoSuperPass.trim(),
      nombre: nuevoSuperNombre.trim() || 'SuperAdmin / Desarrollador'
    });
    alert('¡Tus credenciales de Desarrollador Root han sido actualizadas con éxito!');
  };

  const handleCambiarClaveDesarrollador = async (e) => {
    e.preventDefault();
    if (nuevaClaveDesarrollador.length < 8) {
      alert('La nueva contraseña debe tener al menos 8 caracteres.');
      return;
    }
    if (nuevaClaveDesarrollador !== confirmarClaveDesarrollador) {
      alert('Las contraseñas no coinciden.');
      return;
    }

    try {
      const { error } = await supabase.auth.updateUser({ password: nuevaClaveDesarrollador });
      if (error) throw error;
    } catch (error) {
      alert(error.message || 'No se pudo cambiar la contraseña.');
      return;
    }
    try {
      await requestStaffApi('/api/staff/credentials', {
        method: 'PATCH',
        body: JSON.stringify({ action: 'password-updated' })
      });
    } catch (error) {
      alert(`La contraseña cambió, pero no se pudo registrar la fecha del cambio: ${error.message}`);
      return;
    }
    setNuevaClaveDesarrollador('');
    setConfirmarClaveDesarrollador('');
    alert('La contraseña del desarrollador se actualizó correctamente.');
  };

  const handleCrearTenant = async (e) => {
    e.preventDefault();
    const email = nuevoEmailTenant.trim().toLowerCase();
    if (!email || !nuevoPassTenant) {
      alert('Ingresa el correo electrónico y la contraseña.');
      return;
    }
    const emailName = email.split('@')[0];
    const name = nuevoNombreBarberia.trim() || `Barbería ${emailName}`;
    const displayName = nuevoDuenoBarberia.trim() || emailName;
    const username = (nuevoUserTenant.trim() || emailName)
      .toLowerCase()
      .replace(/[^a-z0-9_.-]/g, '')
      .slice(0, 64) || 'cuenta';
    const maxBarbersValue = Number(newTenantMaxBarbers);
    const maxBarbers = Number.isInteger(maxBarbersValue) && maxBarbersValue >= 1
      ? maxBarbersValue
      : 1;
    const priceValue = Number(newTenantPriceCop);
    const priceCop = String(newTenantPriceCop).trim() !== ''
      && Number.isFinite(priceValue)
      && priceValue >= 0
      ? priceValue
      : 0;
    const requestedSubscriptionDays = Number(newTenantPlan.days);
    const subscriptionDays = Number.isInteger(requestedSubscriptionDays)
      && requestedSubscriptionDays >= 1
      && requestedSubscriptionDays <= 3650
      ? requestedSubscriptionDays
      : 30;

    const id = generarCodigoUnico('sede');
    const createdAt = new Date();
    const isIndefinite = newTenantPlan.kind === 'indefinite';
    const expiresAt = isIndefinite
      ? null
      : new Date(createdAt.getTime() + subscriptionDays * DAY_MS).toISOString();
    const membership = {
      maxBarbers,
      priceCop,
      showPlanInfo: Boolean(newTenantShowPlanInfo),
      uiMode: 'full',
      modules: normalizeSaasModules(newTenantFeatureModules, false),
      saasPlanId: newTenantSaasPlanId,
      saasPlanName: saasPlans.find(plan => String(plan.id) === String(newTenantSaasPlanId))?.name || ''
    };
    let createdUserId = null;
    if (supabaseConfigured) {
      try {
        const result = await requestStaffApi('/api/tenants/create', {
          method: 'POST',
          body: JSON.stringify({
            id,
            publicCode: id,
            name,
            entityType: 'shop',
            email,
            password: nuevoPassTenant,
            username: null,
            displayName,
            subscriptionDays: isIndefinite ? null : subscriptionDays,
            isIndefinite,
            membership
          })
        });
        createdUserId = result.userId;
      } catch (error) {
        alert(`No se pudo crear la barbería con el plan seleccionado: ${error.message}`);
        return;
      }
    }

    const nuevaSede = {
      id,
      codigoPublico: id,
      nombreBarberia: name,
      nombreAnterior: 'Nueva Sede (Creada por Dev)',
      dueno: displayName,
      estadoLicencia: 'Activa',
      bloqueadoDesarrollador: false,
      accessDisabled: false,
      agendaPausada: false,
      mensajePausaGeneral: MENSAJE_PAUSA_SEDE,
      globalTimer: { ...TURNOS_DISPONIBLES },
      expiresAt,
      subscription_expires_at: expiresAt,
      auto_expiration_exempt: false,
      autoSubscriptionLocked: false,
      isIndefinite,
      diasRestantes: isIndefinite ? null : subscriptionDays,
      app_settings: { saasMembership: membership },
      quick_turn_enabled: getSaasModuleState(membership.modules, 'quickTurn') === 'active',
      createdAt: createdAt.toISOString(),
      whatsappContacto: nuevoWpBarberia.trim(),
      usernameAdmin: username,
      passwordAdmin: supabaseConfigured ? '' : nuevoPassTenant.trim(),
      authUserId: createdUserId,
      maxBarbers: membership.maxBarbers,
      priceCop: membership.priceCop || 0,
      showPlanInfo: membership.showPlanInfo,
      uiMode: membership.uiMode,
      modules: membership.modules,
      saasPlanId: membership.saasPlanId,
      membershipPlanName: membership.saasPlanName
    };

    setTenants([...tenants, nuevaSede]);
    setNuevoNombreBarberia('');
    setNuevoDuenoBarberia('');
    setNuevoWpBarberia('');
    setNuevoUserTenant('');
    setNuevoEmailTenant('');
    setNuevoPassTenant('');
    setNewTenantPlan(defaultSubscriptionPlan());
    setNewTenantSaasPlanId('');
    setNewTenantMaxBarbers(1);
    setNewTenantPriceCop(0);
    setNewTenantShowPlanInfo(false);
    setNewTenantFeatureModules(normalizeSaasModules(null, false));
    alert(supabaseConfigured
      ? `¡Barbería "${nuevaSede.nombreBarberia}" creada! El administrador ingresará con su correo y contraseña de Supabase.`
      : `¡Barbería "${nuevaSede.nombreBarberia}" creada con éxito!`);
  };

  const iniciarEdicionTenant = (t) => {
    setTenantEditandoId(t.id);
    setEditTenantNombre(t.nombreBarberia);
    setEditTenantDueno(t.dueno);
    setEditTenantUser(t.usernameAdmin || 'admin');
    setEditTenantPass('');
    setEditTenantWp(t.whatsappContacto);
    setEditTenantEmail(accountEmailsByUserId[t.authUserId] || t.email || '');
  };

  const actualizarTenantServidor = async (id, updates) => {
    if (!supabaseConfigured) return null;
    const result = await requestStaffApi('/api/tenants/update', {
      method: 'PATCH',
      body: JSON.stringify({ id, ...updates })
    });
    return result.tenant;
  };

  const actualizarNombrePerfilDev = async (userId, displayName) => {
    const cleanName = displayName.trim();
    if (!cleanName || cleanName.length > 120) {
      throw new Error('El nombre del perfil debe tener entre 1 y 120 caracteres.');
    }
    await requestStaffApi('/api/staff/credentials', {
      method: 'PATCH',
      body: JSON.stringify({ userId, action: 'rename', displayName: cleanName })
    });
    setTenants(current => current.map(account => account.authUserId === userId
      ? { ...account, dueno: cleanName }
      : account));
    setPerfilesIndependientes(current => current.map(account => account.authUserId === userId
      ? { ...account, propietario: cleanName }
      : account));
    setBarberos(current => current.map(account => account.authUserId === userId
      ? { ...account, nombre: cleanName }
      : account));
  };

  const actualizarCorreoPerfilDev = async (userId, email) => {
    const cleanEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('Ingresa un correo de acceso válido.');
    }
    await requestStaffApi('/api/staff/credentials', {
      method: 'PATCH',
      body: JSON.stringify({ userId, action: 'change-email', email: cleanEmail })
    });
    setAccountEmailsByUserId(current => ({ ...current, [userId]: cleanEmail }));
    setTenants(current => current.map(account => account.authUserId === userId
      ? { ...account, email: cleanEmail }
      : account));
    setPerfilesIndependientes(current => current.map(account => account.authUserId === userId
      ? { ...account, email: cleanEmail }
      : account));
    setBarberos(current => current.map(account => account.authUserId === userId
      ? { ...account, email: cleanEmail }
      : account));
  };

  const handleGuardarTenantDev = async (e, id) => {
    e.preventDefault();
    let remoteTenant = null;
    if (supabaseConfigured) {
      try {
        const tenant = tenants.find(item => item.id === id);
        const currentEmail = accountEmailsByUserId[tenant?.authUserId] || tenant?.email || '';
        const nextEmail = editTenantEmail.trim().toLowerCase();
        if (nextEmail && nextEmail !== currentEmail.toLowerCase()) {
          if (!tenant?.authUserId) throw new Error('No se pudo identificar la cuenta del administrador.');
          await actualizarCorreoPerfilDev(tenant.authUserId, nextEmail);
        }
        if (editTenantDueno.trim() !== (tenant?.dueno || '').trim()) {
          if (!tenant?.authUserId) throw new Error('No se pudo identificar el perfil del administrador.');
          await actualizarNombrePerfilDev(tenant.authUserId, editTenantDueno);
        }
        remoteTenant = await actualizarTenantServidor(id, { name: editTenantNombre });
      } catch (error) {
        alert(error.message);
        return;
      }
    }
    const actualizados = tenants.map(t => {
      if (t.id === id) {
        return {
          ...t,
          nombreAnterior: t.nombreBarberia,
          nombreBarberia: remoteTenant?.name || editTenantNombre.trim(),
          ...(supabaseConfigured ? {
            dueno: editTenantDueno.trim()
          } : {
            dueno: editTenantDueno.trim(),
            usernameAdmin: editTenantUser.trim().toLowerCase(),
            passwordAdmin: editTenantPass.trim() || t.passwordAdmin,
            whatsappContacto: editTenantWp.trim()
          })
        };
      }
      return t;
    });
    setTenants(actualizados);
    setTenantEditandoId(null);
    alert(supabaseConfigured
      ? '¡Nombre de la barbería y del perfil actualizado! Las credenciales se administran en Supabase.'
      : '¡Barbería y credenciales de administrador actualizadas con éxito!');
  };

  const iniciarEdicionIndependiente = (pi) => {
    setPerfilIndepEditandoId(pi.id);
    setEditIndepNombre(pi.nombreBarberia);
    setEditIndepPropietario(pi.propietario);
    setEditIndepUser(pi.username);
    setEditIndepClave('');
    setEditIndepEmail(accountEmailsByUserId[pi.authUserId] || pi.email || '');
  };

  const handleGuardarIndependienteDev = async (e, id) => {
    e.preventDefault();
    let remoteTenant = null;
    if (supabaseConfigured) {
      try {
        const profile = perfilesIndependientes.find(item => item.id === id);
        const currentEmail = accountEmailsByUserId[profile?.authUserId] || profile?.email || '';
        const nextEmail = editIndepEmail.trim().toLowerCase();
        if (nextEmail && nextEmail !== currentEmail.toLowerCase()) {
          if (!profile?.authUserId) throw new Error('No se pudo identificar la cuenta independiente.');
          await actualizarCorreoPerfilDev(profile.authUserId, nextEmail);
        }
        if (editIndepPropietario.trim() !== (profile?.propietario || '').trim()) {
          if (!profile?.authUserId) throw new Error('No se pudo identificar el perfil independiente.');
          await actualizarNombrePerfilDev(profile.authUserId, editIndepPropietario);
        }
        remoteTenant = await actualizarTenantServidor(id, { name: editIndepNombre });
      } catch (error) {
        alert(error.message);
        return;
      }
    }
    const actualizados = perfilesIndependientes.map(pi => {
      if (pi.id === id) {
        return {
          ...pi,
          nombreAnterior: pi.nombreBarberia,
          nombreBarberia: remoteTenant?.name || editIndepNombre.trim(),
          ...(supabaseConfigured ? {
            propietario: editIndepPropietario.trim()
          } : {
            propietario: editIndepPropietario.trim(),
            username: editIndepUser.trim().toLowerCase(),
            clave: editIndepClave.trim() || pi.clave
          })
        };
      }
      return pi;
    });
    setPerfilesIndependientes(actualizados);
    setPerfilIndepEditandoId(null);
    alert(supabaseConfigured
      ? '¡Nombre del perfil independiente y del propietario actualizado! Las credenciales se administran en Supabase.'
      : '¡Perfil independiente actualizado con éxito!');
  };

  const handleGuardarNombreBarberoDev = async (event, barber) => {
    event.preventDefault();
    if (!barber.authUserId) {
      alert('No se pudo identificar el perfil del barbero.');
      return;
    }
    try {
      const currentEmail = accountEmailsByUserId[barber.authUserId] || barber.email || '';
      const nextEmail = nuevoCorreoBarberoDev.trim().toLowerCase();
      if (nextEmail && nextEmail !== currentEmail.toLowerCase()) {
        await actualizarCorreoPerfilDev(barber.authUserId, nextEmail);
      }
      await actualizarNombrePerfilDev(barber.authUserId, nuevoNombreBarberoDev);
      setBarberoEditandoNombre(null);
      setNuevoNombreBarberoDev('');
      setNuevoCorreoBarberoDev('');
      alert('El nombre del perfil se actualizó correctamente.');
    } catch (error) {
      alert(error.message || 'No se pudo actualizar el nombre del perfil.');
    }
  };

  const handleCrearPerfilIndependienteNuevo = async (e) => {
    e.preventDefault();
    const email = nuevoEmailIndep.trim().toLowerCase();
    if (!email || !nuevoIndepPass) {
      alert('Ingresa el correo electrónico y la contraseña.');
      return;
    }
    const emailName = email.split('@')[0];
    const name = nuevoIndepNombre.trim() || `Perfil de ${emailName}`;
    const displayName = nuevoIndepPropietario.trim() || emailName;
    const username = (nuevoIndepUser.trim() || emailName)
      .toLowerCase()
      .replace(/[^a-z0-9_.-]/g, '')
      .slice(0, 64) || 'cuenta';
    const maxBarbersValue = Number(newIndependentMaxBarbers);
    const maxBarbers = Number.isInteger(maxBarbersValue) && maxBarbersValue >= 1
      ? maxBarbersValue
      : 1;
    const priceValue = Number(newIndependentPriceCop);
    const priceCop = String(newIndependentPriceCop).trim() !== ''
      && Number.isFinite(priceValue)
      && priceValue >= 0
      ? priceValue
      : 0;
    const requestedSubscriptionDays = Number(newIndependentPlan.days);
    const subscriptionDays = Number.isInteger(requestedSubscriptionDays)
      && requestedSubscriptionDays >= 1
      && requestedSubscriptionDays <= 3650
      ? requestedSubscriptionDays
      : 30;

    const id = generarCodigoUnico('barbero');
    const createdAt = new Date();
    const isIndefinite = newIndependentPlan.kind === 'indefinite';
    const expiresAt = isIndefinite
      ? null
      : new Date(createdAt.getTime() + subscriptionDays * DAY_MS).toISOString();
    const membership = {
      maxBarbers,
      priceCop,
      showPlanInfo: Boolean(newIndependentShowPlanInfo),
      uiMode: 'full',
      modules: normalizeSaasModules(newIndependentFeatureModules, false),
      saasPlanId: newIndependentSaasPlanId,
      saasPlanName: saasPlans.find(plan => String(plan.id) === String(newIndependentSaasPlanId))?.name || '',
      independentSuppliesEnabled: newIndependentSuppliesEnabled
    };
    let createdUserId = null;
    if (supabaseConfigured) {
      try {
        const result = await requestStaffApi('/api/tenants/create', {
          method: 'POST',
          body: JSON.stringify({
            id,
            publicCode: id,
            name,
            entityType: 'independent',
            email,
            password: nuevoIndepPass,
            username: null,
            displayName,
            subscriptionDays: isIndefinite ? null : subscriptionDays,
            isIndefinite,
            membership
          })
        });
        createdUserId = result.userId;
      } catch (error) {
        alert(`No se pudo crear el perfil independiente con el plan seleccionado: ${error.message}`);
        return;
      }
    }
    let chairRentPreferenceWarning = '';
    try {
      const result = await onSaveProfileFields({ id, authUserId: createdUserId }, {
        show_chair_rent: newIndependentShowChairRent
      });
      chairRentPreferenceWarning = result.warning || '';
    } catch (error) {
      chairRentPreferenceWarning = error.message || 'No se pudo guardar la preferencia de alquiler de puesto.';
    }

    const nuevoIndep = {
      id,
      entityId: id,
      codigoPublico: id,
      nombreBarberia: name,
      nombreAnterior: 'Perfil Creado por Dev',
      username,
      clave: supabaseConfigured ? '' : nuevoIndepPass.trim(),
      authUserId: createdUserId,
      propietario: displayName,
      estadoLicencia: 'Activa',
      bloqueadoDesarrollador: false,
      active: true,
      accessDisabled: false,
      billingCycleDays: isIndefinite ? null : subscriptionDays,
      billingCycleStartedAt: createdAt.toISOString(),
      expiresAt,
      subscription_expires_at: expiresAt,
      auto_expiration_exempt: false,
      autoSubscriptionLocked: false,
      isIndefinite,
      lastActiveAt: null,
      createdAt: createdAt.toISOString(),
      accessBlocked: false,
      diasRestantes: isIndefinite ? null : subscriptionDays,
      app_settings: {
        independentServices: {
          [id]: [{ id: 'si1', nombre: 'Corte Ejecutivo Solo', precio: 30000, duracion: '30 min' }]
        },
        saasMembership: membership
      },
      quick_turn_enabled: getSaasModuleState(membership.modules, 'quickTurn') === 'active',
      maxBarbers: membership.maxBarbers,
      priceCop: membership.priceCop || 0,
      showPlanInfo: membership.showPlanInfo,
      showChairRent: Boolean(newIndependentShowChairRent),
      uiMode: membership.uiMode,
      modules: membership.modules,
      saasPlanId: membership.saasPlanId,
      membershipPlanName: membership.saasPlanName,
      independentSuppliesEnabled: membership.independentSuppliesEnabled,
      independentSupplies: [],
      agendaPausada: false,
      mensajePausa: 'Lo siento, hoy no tendré servicio de barbería independiente.',
      ingresosMesAnterior: 1200000,
      serviciosPropios: [
        { id: 'si1', nombre: 'Corte Ejecutivo Solo', precio: 30000, duracion: '30 min' }
      ]
    };

    setPerfilesIndependientes([...perfilesIndependientes, nuevoIndep]);
    setNuevoIndepNombre('');
    setNuevoIndepPropietario('');
    setNuevoIndepUser('');
    setNuevoEmailIndep('');
    setNuevoIndepPass('');
    setNewIndependentPlan(defaultSubscriptionPlan());
    setNewIndependentSaasPlanId('');
    setNewIndependentMaxBarbers(1);
    setNewIndependentPriceCop(0);
    setNewIndependentShowPlanInfo(false);
    setNewIndependentSuppliesEnabled(false);
    setNewIndependentShowChairRent(false);
    setNewIndependentFeatureModules(normalizeSaasModules(null, false));
    alert(supabaseConfigured
      ? `¡Perfil independiente creado! Ya puede ingresar con su correo y contraseña de Supabase.${chairRentPreferenceWarning ? ` ${chairRentPreferenceWarning}` : ''}`
      : `¡Perfil independiente creado exitosamente!${chairRentPreferenceWarning ? ` ${chairRentPreferenceWarning}` : ''}`);
  };

  const handleModificarClaveBarberoDev = (e, barberoId) => {
    e.preventDefault();
    if (!nuevaClaveBarberoDev.trim()) return;
    setBarberos(barberos.map(b => b.id === barberoId ? { ...b, claveAcceso: nuevaClaveBarberoDev.trim() } : b));
    setBarberoEditandoClave(null);
    setNuevaClaveBarberoDev('');
    alert('¡Contraseña del barbero modificada con éxito!');
  };

  const handleLogoTenantDev = async (tenant, logo) => {
    if (supabaseConfigured) {
      await requestStaffApi('/api/tenants/settings', {
        method: 'PATCH',
        body: JSON.stringify({ id: tenant.id, settings: { logo } })
      });
    }
    setTenants(current => current.map(item => item.id === tenant.id ? { ...item, logo } : item));
  };

  const handleLogoIndependienteDev = async (profile, logo) => {
    if (supabaseConfigured) {
      await requestStaffApi('/api/tenants/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          id: profile.sedeId || profile.id,
          settings: { independentLogos: { [profile.id]: logo } }
        })
      });
    }
    setPerfilesIndependientes(current => current.map(item => item.id === profile.id ? { ...item, logo } : item));
  };

  const actualizarEstadoCuenta = (id, patch, setter, cuentas) => {
    const cuenta = cuentas.find(item => item.id === id);
    if (!cuenta) return;
    const next = {};
    if (patch.licenseStatus !== undefined) {
      next.estadoLicencia = patch.licenseStatus === 'active' ? 'Activa' : 'Pausada (Vencida)';
    }
    if (patch.developerBlocked !== undefined) next.bloqueadoDesarrollador = patch.developerBlocked;
    const save = async () => {
      try {
        await actualizarTenantServidor(id, patch);
        setter(cuentas.map(item => item.id === id ? { ...item, ...next } : item));
      } catch (error) {
        alert(error.message);
      }
    };
    if (supabaseConfigured) {
      save();
      return;
    }
    setter(cuentas.map(item => item.id === id ? { ...item, ...next } : item));
  };

  const togglePausarTenant = (id) => {
    const account = tenants.find(t => t.id === id);
    if (!account) return;
    const licenseStatus = account.estadoLicencia === 'Activa' ? 'paused' : 'active';
    actualizarEstadoCuenta(id, { licenseStatus }, setTenants, tenants);
  };

  const toggleTenantSelfManagement = async (tenant) => {
    const enabled = tenant.barberSelfManagementEnabled !== true;
    setTenantSelfManagementSavingId(tenant.id);
    setTenantSelfManagementError('');
    try {
      if (!onToggleTenantSelfManagement) throw new Error('No está disponible el permiso de autogestión para sedes.');
      await onToggleTenantSelfManagement(tenant.id, enabled);
    } catch (error) {
      setTenantSelfManagementError(error.message || 'No se pudo actualizar el permiso de autogestión de la sede.');
    } finally {
      setTenantSelfManagementSavingId('');
    }
  };

  const toggleBloqueoDesarrolladorTenant = (id) => {
    const account = tenants.find(t => t.id === id);
    if (!account) return;
    actualizarEstadoCuenta(id, { developerBlocked: !account.bloqueadoDesarrollador }, setTenants, tenants);
  };

  const toggleBloqueoDesarrolladorIndependiente = (id) => {
    const account = perfilesIndependientes.find(pi => pi.id === id);
    if (!account) return;
    actualizarEstadoCuenta(id, { developerBlocked: !account.bloqueadoDesarrollador }, setPerfilesIndependientes, perfilesIndependientes);
  };

  const togglePausarIndependiente = (id) => {
    const account = perfilesIndependientes.find(pi => pi.id === id);
    if (!account) return;
    const licenseStatus = account.estadoLicencia === 'Activa' ? 'paused' : 'active';
    actualizarEstadoCuenta(id, { licenseStatus }, setPerfilesIndependientes, perfilesIndependientes);
  };

  const eliminarPerfilIndependiente = (id, nombre) => {
    if (window.confirm(`¿Está seguro de eliminar definitivamente el perfil independiente "${nombre}"?`)) {
      setPerfilesIndependientes(perfilesIndependientes.filter(pi => pi.id !== id));
      alert('Perfil independiente eliminado del sistema correctamente.');
    }
  };

  const eliminarTenant = (id, nombre) => {
    if (window.confirm(`¿Está seguro de eliminar definitivamente la barbería "${nombre}"?`)) {
      setTenants(tenants.filter(t => t.id !== id));
    }
  };

  const accederTenantTiempoReal = (tenantObj) => {
    alert(`Accediendo en tiempo real a la barbería: ${tenantObj.nombreBarberia}.`);
    onBeginInspection('tenant', tenantObj);
    setTenantVistaDesarrolladorId(tenantObj.id);
    setPerfilVistaDesarrolladorId(null);
    setBarberoVistaDesarrolladorId(null);
    setActiveRole('admin');
  };

  const accederIndependienteTiempoReal = (piObj) => {
    alert(`Accediendo en tiempo real a la barbería independiente de ${piObj.propietario}.`);
    onBeginInspection('independent', piObj);
    setPerfilVistaDesarrolladorId(piObj.id);
    setTenantVistaDesarrolladorId(null);
    setBarberoVistaDesarrolladorId(null);
    setActiveRole('barbero_independiente');
  };

  const accederBarberoTiempoReal = (barberoObj) => {
    alert(`Accediendo en tiempo real al panel de ${barberoObj.nombre || barberoObj.username || 'barbero'}.`);
    onBeginInspection('barber', barberoObj);
    setBarberoVistaDesarrolladorId(barberoObj.id);
    setTenantVistaDesarrolladorId(null);
    setPerfilVistaDesarrolladorId(null);
    setActiveRole('barbero');
  };

  const redeemCode = async (event) => {
    event.preventDefault();
    setPlatformControlsBusy(true);
    setPlatformControlsError('');
    setPlatformControlsMessage('');
    try {
      if (!supabaseConfigured || !supabase) throw new Error('Conecta Supabase para canjear códigos.');
      const [targetKind, targetId] = activationTarget.split('|');
      const result = await redeemActivationCode(supabase, {
        code: activationCode,
        targetId,
        targetKind,
        actor: {
          id: usuarioAutenticado?.id,
          display_name: usuarioAutenticado?.nombre,
          email: usuarioAutenticado?.email,
          role: 'developer'
        },
        developerConfig: platformDeveloperConfig
      });
      const patch = {
        subscription_expires_at: result.subscriptionExpiresAt,
        autoSubscriptionLocked: evaluateAutoSubscriptionLock(
          result.account,
          platformDeveloperConfig,
          currentTime
        )
      };
      if (targetKind === 'tenant') {
        setTenants(current => current.map(account => account.id === targetId ? { ...account, ...patch } : account));
      } else {
        setBarberos(current => current.map(account => account.id === targetId ? { ...account, ...patch } : account));
        setPerfilesIndependientes(current => current.map(account => account.id === targetId ? { ...account, ...patch } : account));
      }
      setActivationCode('');
      setPlatformControlsMessage(`Código canjeado. Nueva fecha de vencimiento: ${new Date(result.subscriptionExpiresAt).toLocaleDateString()}.`);
      await refreshActivationRevenue();
    } catch (error) {
      setPlatformControlsError(error.message || 'No se pudo canjear el código.');
    } finally {
      setPlatformControlsBusy(false);
    }
  };

  const toggleAutoBilling = async () => {
    if (!supabaseConfigured || !supabase || !platformDeveloperConfig) {
      setDeveloperSettingsError('No se pudo cargar platform_developer_config en Supabase.');
      return;
    }
    setDeveloperSettingsSaving(true);
    setDeveloperSettingsError('');
    setDeveloperSettingsMessage('');
    try {
      const updated = await updateDeveloperConfigFields(supabase, platformDeveloperConfig, {
        auto_billing_enabled: platformDeveloperConfig.auto_billing_enabled !== true
      });
      setPlatformDeveloperConfig(updated);
      setDeveloperSettingsMessage(`Cobro y corte automático ${updated.auto_billing_enabled ? 'activados' : 'desactivados'}.`);
    } catch (error) {
      setDeveloperSettingsError(error.message || 'No se pudo cambiar el cobro automático.');
    } finally {
      setDeveloperSettingsSaving(false);
    }
  };

  const saveHeartbeatSetting = async () => {
    if (!supabaseConfigured || !supabase || !platformDeveloperConfig) {
      setHeartbeatError('No se pudo cargar platform_developer_config en Supabase.');
      return;
    }
    setHeartbeatSaving(true);
    setHeartbeatError('');
    setHeartbeatMessage('');
    try {
      const updated = await updateDeveloperConfigFields(supabase, platformDeveloperConfig, {
        dev_heartbeat_enabled: heartbeatEnabled
      });
      setPlatformDeveloperConfig(updated);
      setHeartbeatMessage(`Prueba de vida ${heartbeatEnabled ? 'habilitada' : 'deshabilitada'} y guardada.`);
    } catch (error) {
      setHeartbeatError(error.message || 'No se pudo guardar la prueba de vida.');
    } finally {
      setHeartbeatSaving(false);
    }
  };

  const saveDeveloperSettings = async (event) => {
    event.preventDefault();
    setDeveloperSettingsSaving(true);
    setDeveloperSettingsError('');
    setDeveloperSettingsMessage('');
    try {
      if (!supabaseConfigured || !supabase || !platformDeveloperConfig) {
        throw new Error('Conecta Supabase y carga la configuración del desarrollador antes de guardar.');
      }
      const inactivityDaysValue = Number(inactivityDays);
      if (!Number.isInteger(inactivityDaysValue) || inactivityDaysValue < 1) {
        throw new Error('Los días de inactividad deben ser un entero igual o mayor a 1.');
      }
      if (paymentLinkUrl.trim()) {
        const paymentUrl = new URL(paymentLinkUrl.trim());
        if (!['http:', 'https:'].includes(paymentUrl.protocol)) {
          throw new Error('El enlace de pago debe usar HTTPS o HTTP.');
        }
      }

      let configBeforeSave = platformDeveloperConfig;
      if (coDeveloperAction !== 'keep') {
        if (!successorProfileId.trim()) throw new Error('Ingresa el UUID del perfil para modificar is_co_developer.');
        if (['assign', 'transfer'].includes(coDeveloperAction)) {
          if (!successorEmail.trim()) throw new Error('Ingresa el correo del co-desarrollador o sucesor.');
          const ownership = await assignOrTransferDeveloperOwnership(supabase, {
            targetUserId: successorProfileId.trim(),
            targetEmail: successorEmail,
            transfer: coDeveloperAction === 'transfer',
            actor: {
              id: usuarioAutenticado?.id,
              display_name: usuarioAutenticado?.nombre,
              email: usuarioAutenticado?.email,
              role: 'developer'
            },
            developerConfig: platformDeveloperConfig
          });
          if (coDeveloperAction === 'transfer') {
            configBeforeSave = { ...platformDeveloperConfig, successor_email: ownership.successorEmail };
          }
        } else {
          const { data, error } = await supabase
            .from('user_profiles')
            .update({ is_co_developer: false })
            .eq('id', successorProfileId.trim())
            .select('id')
            .maybeSingle();
          if (error) throw error;
          if (!data) throw new Error('No se encontró el perfil para retirar el acceso de co-desarrollador.');
        }
      }

      const updated = await updateDeveloperConfigFields(supabase, configBeforeSave, {
        payment_method_label: paymentMethodLabel.trim() || null,
        payment_account_number: paymentAccountNumber.trim() || null,
        payment_breb_key: paymentBrebKey.trim() || null,
        payment_account_holder: paymentAccountHolder.trim() || null,
        payment_link_url: paymentLinkUrl.trim() || null,
        dev_inactivity_days: inactivityDaysValue,
        successor_name: successorName.trim() || null,
        successor_email: successorEmail.trim().toLowerCase() || null
      });
      setPlatformDeveloperConfig(updated);
      setDeveloperSettingsMessage('Configuración de recaudo y sucesión guardada.');
    } catch (error) {
      setDeveloperSettingsError(error.message || 'No se pudo guardar la configuración del desarrollador.');
    } finally {
      setDeveloperSettingsSaving(false);
    }
  };

  const generateActivationPin = async (event) => {
    event.preventDefault();
    setActivationPinSaving(true);
    setActivationPinError('');
    setGeneratedPin('');
    try {
      if (!supabaseConfigured || !supabase) throw new Error('Conecta Supabase para generar PIN.');
      if (!platformDeveloperConfig) throw new Error('No se pudo verificar el modo seguro; la generación de PIN quedó bloqueada.');
      assertPlatformBillingAllowed(platformDeveloperConfig);
      const code = await createActivationCode(supabase, {
        days: activationDays,
        planType: activationPlanType,
        priceCop: activationPriceCop
      });
      setGeneratedPin(code.code);
      setActivationPriceCop('');
      const revenue = await loadActivationCodeFinancials(supabase);
      setActivationRevenue(revenue);
      setActivationRevenueError('');
    } catch (error) {
      setActivationPinError(error.message || 'No se pudo generar el PIN.');
    } finally {
      setActivationPinSaving(false);
    }
  };

  const refreshActivationRevenue = async () => {
    if (!supabaseConfigured || !supabase) {
      setActivationRevenueError('Conecta Supabase para consultar los ingresos de PIN.');
      return;
    }
    setActivationRevenueLoading(true);
    setActivationRevenueError('');
    try {
      setActivationRevenue(await loadActivationCodeFinancials(supabase));
    } catch (error) {
      setActivationRevenueError(error.message || 'No se pudieron cargar los ingresos de PIN.');
    } finally {
      setActivationRevenueLoading(false);
    }
  };

  const copyGeneratedPin = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('El navegador no permite copiar el PIN.');
      await navigator.clipboard.writeText(generatedPin);
      setActivationPinError('');
    } catch (error) {
      setActivationPinError(error.message || 'No se pudo copiar el PIN.');
    }
  };

  const activationTargets = [
    ...tenantsDeBarberia.map(account => ({ id: account.id, name: account.nombreBarberia, kind: 'tenant' })),
    ...perfilesIndependientes.map(account => ({ id: account.id, name: account.nombreBarberia, kind: 'booking_entity' }))
  ];
  const withAccountEmail = account => ({
    ...account,
    email: accountEmailsByUserId[account.authUserId] || account.email || ''
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', width: '100%', boxSizing: 'border-box' }}>
      <div style={{ borderBottom: '1px solid rgba(245, 158, 11, 0.2)', paddingBottom: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h2 style={{ fontSize: '18px', fontWeight: 'bold', color: '#fbbf24', margin: 0, display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Server style={{ width: '20px', height: '20px' }} /> Consola Desarrollador ({supabaseConfigured ? 'Autenticación Supabase' : superAdminCreds.username})
          </h2>
          <p style={{ color: '#94a3b8', fontSize: '11px', margin: '2px 0 0 0' }}>Administración global, WhatsApp de renovación, credenciales root y control de licencias</p>
        </div>
        <span style={{ backgroundColor: 'rgba(245, 158, 11, 0.2)', color: '#fbbf24', padding: '4px 8px', borderRadius: '4px', fontSize: '10px', fontWeight: 'bold' }}>Acceso Root</span>
      </div>

      <RoleGuide role="developer" />

      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', padding: '10px 12px', backgroundColor: '#1e293b', border: '1px solid #f59e0b', borderRadius: '8px' }}>
        <button
          type="button"
          onClick={() => {
            const accountsPanel = document.getElementById('developer-global-accounts');
            if (!accountsPanel) return;
            const accountDetails = accountsPanel.querySelector('details');
            if (accountDetails) accountDetails.open = true;
            if (typeof accountsPanel.scrollIntoView === 'function') {
              accountsPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
          }}
          style={{ backgroundColor: '#b45309', color: '#fff', border: '1px solid #fbbf24', borderRadius: '6px', padding: '8px 11px', fontSize: '11px', fontWeight: 'bold', cursor: 'pointer' }}
        >
          Abrir Modo Espejo
        </button>
        <span style={{ color: '#fde68a', fontSize: '10px' }}>
          Elige una sede o perfil en Control Global y pulsa “Entrar”. La inspección usa los datos conectados; no es un sandbox.
        </span>
      </div>

      <details open style={{ backgroundColor: '#0f172a', border: '1px solid #3b82f6', borderRadius: '12px' }}>
        <summary style={{ padding: '12px 16px', color: '#93c5fd', fontSize: '13px', fontWeight: 'bold', cursor: 'pointer' }}>
          Cómo usar este panel y el modo espejo
        </summary>
        <div style={{ padding: '0 16px 14px', color: '#cbd5e1', fontSize: '11px', lineHeight: 1.6 }}>
          <p style={{ margin: '0 0 7px' }}>
            <strong style={{ color: '#e2e8f0' }}>Control en vivo:</strong> en “Control Global de Cuentas y Barberos” busca una sede o perfil para revisar y gestionar sus planes, vigencia y acceso. Restablece claves desde las opciones de credenciales; las claves anteriores no se pueden consultar. Usa “Copiar link directo” para compartir enlaces públicos de sedes o perfiles independientes.
          </p>
          <p style={{ margin: '0 0 7px' }}>
            <strong style={{ color: '#e2e8f0' }}>Ver:</strong> abre la ficha de inspección sin entrar al panel de la cuenta. Revisa sus métricas y Novedades/Alertas, incluido el movimiento más reciente y su historial.
          </p>
          <p style={{ margin: '0 0 7px' }}>
            <strong style={{ color: '#e2e8f0' }}>Modo espejo:</strong> “Entrar” muestra la experiencia de la sede o perfil seleccionado y “Volver a Desarrollador” regresa a esta consola. Es una inspección sobre la cuenta y los datos conectados, no un sandbox; cualquier cambio que guardes puede afectar producción.
          </p>
          <p style={{ margin: 0 }}>
            <strong style={{ color: '#e2e8f0' }}>Antes de publicar:</strong> prueba primero en un entorno de staging separado, con URL, proyecto Supabase y cuentas de prueba propios. Valida allí planes, accesos, enlaces, “Ver” y el modo espejo; publica a producción solo después de comprobar el resultado y confirmar que la configuración de producción apunta a sus recursos reales.
          </p>
        </div>
      </details>

      <section style={{ backgroundColor: '#0f172a', border: '1px solid #f59e0b', padding: '16px', borderRadius: '12px' }}>
        <h3 style={{ margin: '0 0 8px', color: '#fbbf24', fontSize: '14px' }}>Cobro y corte automático por vencimiento</h3>
        <p style={{ margin: '0 0 10px', color: '#cbd5e1', fontSize: '11px' }}>Control independiente de pausas de agenda, prueba de autogestión y caducidad de contraseñas.</p>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <button
            type="button"
            role="switch"
            aria-label="Cobro automático por vencimiento"
            aria-checked={platformDeveloperConfig?.auto_billing_enabled === true}
            disabled={!supabaseConfigured || !platformDeveloperConfig || developerSettingsSaving}
            onClick={toggleAutoBilling}
            style={{ width: '48px', height: '26px', padding: '3px', border: 0, borderRadius: '999px', backgroundColor: platformDeveloperConfig?.auto_billing_enabled === true ? '#b45309' : '#475569', cursor: !supabaseConfigured || !platformDeveloperConfig || developerSettingsSaving ? 'not-allowed' : 'pointer' }}
          >
            <span aria-hidden="true" style={{ display: 'block', width: '20px', height: '20px', borderRadius: '50%', backgroundColor: '#fff', transform: platformDeveloperConfig?.auto_billing_enabled === true ? 'translateX(22px)' : 'translateX(0)', transition: 'transform 150ms ease' }} />
          </button>
          <strong style={{ color: platformDeveloperConfig?.auto_billing_enabled === true ? '#fbbf24' : '#cbd5e1', fontSize: '12px' }}>
            {platformDeveloperConfig?.auto_billing_enabled === true ? 'Activado' : 'Desactivado'}
          </strong>
          <span style={{ color: '#94a3b8', fontSize: '11px' }}>Las cuentas exentas y la gracia configurada conservan su propio estado.</span>
        </div>
      </section>

      <details style={{ backgroundColor: '#0f172a', border: '1px solid #b45309', borderRadius: '12px' }}>
        <summary style={{ padding: '16px', color: '#fbbf24', fontSize: '14px', fontWeight: 'bold', cursor: 'pointer' }}>
          Recaudo, prueba de vida y sucesión
        </summary>
      <section style={{ padding: '0 16px 16px' }}>
        <form onSubmit={saveDeveloperSettings} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '8px' }}>
          <input value={paymentMethodLabel} onChange={event => setPaymentMethodLabel(event.target.value)} aria-label="Medio de pago" placeholder="Medio de pago (ej. Nequi)" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          <input value={paymentAccountNumber} onChange={event => setPaymentAccountNumber(event.target.value)} aria-label="Número de cuenta de recaudo" placeholder="Número de cuenta Nequi / Bancolombia" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          <input value={paymentBrebKey} onChange={event => setPaymentBrebKey(event.target.value)} aria-label="Llave Bre-B" placeholder="Llave Bre-B" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          <input value={paymentAccountHolder} onChange={event => setPaymentAccountHolder(event.target.value)} aria-label="Titular de la cuenta" placeholder="Titular de la cuenta" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          <input type="url" value={paymentLinkUrl} onChange={event => setPaymentLinkUrl(event.target.value)} aria-label="Enlace de pago" placeholder="Enlace de pago (opcional)" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px', gridColumn: '1 / -1' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '7px', color: '#fde68a', fontSize: '11px' }}>
              <input
                type="checkbox"
                aria-label="Prueba de vida del desarrollador"
                checked={heartbeatEnabled}
                onChange={event => {
                  setHeartbeatEnabled(event.target.checked);
                  setHeartbeatMessage('');
                  setHeartbeatError('');
                }}
              />
              Prueba de vida del desarrollador
            </label>
            <button
              type="button"
              onClick={saveHeartbeatSetting}
              disabled={!supabaseConfigured || !platformDeveloperConfig || heartbeatSaving}
              style={{ backgroundColor: '#92400e', color: '#fff', border: 0, borderRadius: '5px', padding: '7px', fontSize: '10px', fontWeight: 'bold', cursor: heartbeatSaving ? 'wait' : 'pointer' }}
            >
              {heartbeatSaving ? 'Confirmando…' : 'Confirmar y guardar estado'}
            </button>
            {heartbeatError && <span role="alert" style={{ color: '#fca5a5', fontSize: '10px' }}>{heartbeatError}</span>}
            {heartbeatMessage && <span role="status" style={{ color: '#86efac', fontSize: '10px' }}>{heartbeatMessage}</span>}
          </div>
          <label style={{ color: '#cbd5e1', fontSize: '11px' }}>Días de inactividad antes del modo seguro
            <input type="number" min="1" step="1" value={inactivityDays} onChange={event => setInactivityDays(event.target.value)} aria-label="Días de inactividad del desarrollador" style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', padding: '8px', borderRadius: '6px', fontSize: '11px' }} required />
          </label>
          <input value={successorName} onChange={event => setSuccessorName(event.target.value)} aria-label="Nombre del sucesor" placeholder="Nombre del co-desarrollador / sucesor" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          <input type="email" value={successorEmail} onChange={event => setSuccessorEmail(event.target.value)} aria-label="Correo del sucesor" placeholder="Correo del sucesor (vacío para quitar)" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          <input value={successorProfileId} onChange={event => setSuccessorProfileId(event.target.value)} aria-label="UUID del perfil de co-desarrollador" placeholder="UUID del perfil para cambiar is_co_developer" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          <select value={coDeveloperAction} onChange={event => setCoDeveloperAction(event.target.value)} aria-label="Acción is_co_developer" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', padding: '8px', borderRadius: '6px', fontSize: '11px' }}>
            <option value="keep">No cambiar is_co_developer</option>
            <option value="assign">Asignar co-desarrollador</option>
            <option value="transfer">Transferir sucesión y retirar co-desarrolladores previos</option>
            <option value="revoke">Desactivar is_co_developer del perfil</option>
          </select>
          <button type="submit" disabled={!supabaseConfigured || !platformDeveloperConfig || developerSettingsSaving} style={{ gridColumn: '1 / -1', backgroundColor: '#b45309', color: '#fff', border: 0, borderRadius: '6px', padding: '9px', fontWeight: 'bold', cursor: developerSettingsSaving ? 'wait' : 'pointer' }}>
            {developerSettingsSaving ? 'Guardando…' : 'Guardar configuración'}
          </button>
        </form>
        {developerSettingsError && <p role="alert" style={{ color: '#fca5a5', fontSize: '11px' }}>{developerSettingsError}</p>}
        {developerSettingsMessage && <p role="status" style={{ color: '#86efac', fontSize: '11px' }}>{developerSettingsMessage}</p>}
      </section>
      </details>

      <section style={{ backgroundColor: '#0f172a', border: '1px solid #ca8a04', padding: '16px', borderRadius: '12px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <div>
            <h3 style={{ margin: '0 0 4px', color: '#fbbf24', fontSize: '14px' }}>Ingresos SaaS del desarrollador</h3>
            <p style={{ margin: 0, color: '#94a3b8', fontSize: '11px' }}>Suma los PIN usados por tipo de plan y valor COP registrado.</p>
          </div>
          <button type="button" onClick={refreshActivationRevenue} disabled={!supabaseConfigured || activationRevenueLoading} style={{ backgroundColor: '#713f12', color: '#fde68a', border: '1px solid #a16207', borderRadius: '5px', padding: '6px 9px', cursor: 'pointer', fontSize: '10px' }}>Actualizar ingresos</button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))', gap: '8px', marginTop: '10px' }}>
          {[
            ['Barberos Independientes', activationRevenue.independent],
            ['Barberías Administradas', activationRevenue.shop],
            ['Total recaudado', activationRevenue.total]
          ].map(([label, amount]) => (
            <div key={label} style={{ backgroundColor: '#020617', border: '1px solid #78350f', borderRadius: '7px', padding: '10px' }}>
              <span style={{ color: '#fde68a', fontSize: '10px' }}>{label}</span>
              <strong style={{ display: 'block', marginTop: '4px', color: '#fbbf24', fontSize: '16px' }}>{new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(amount)}</strong>
            </div>
          ))}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))', gap: '8px', marginTop: '8px' }}>
          <div style={{ backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '7px', padding: '9px' }}>
            <span style={{ color: '#cbd5e1', fontSize: '10px' }}>Hoy vs. ayer</span>
            <p style={{ margin: '5px 0 0', color: '#fbbf24', fontSize: '12px', fontWeight: 'bold' }}>
              Hoy: {formatRevenueCop(activationRevenuePeriods.today)}
            </p>
            <p style={{ margin: '3px 0 0', color: '#94a3b8', fontSize: '10px' }}>
              Ayer: {formatRevenueCop(activationRevenuePeriods.yesterday)}
            </p>
          </div>
          <div style={{ backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '7px', padding: '9px' }}>
            <span style={{ color: '#cbd5e1', fontSize: '10px' }}>Mes actual vs. anterior</span>
            <p style={{ margin: '5px 0 0', color: '#fbbf24', fontSize: '12px', fontWeight: 'bold' }}>
              Actual: {formatRevenueCop(activationRevenuePeriods.currentMonth)}
            </p>
            <p style={{ margin: '3px 0 0', color: '#94a3b8', fontSize: '10px' }}>
              Anterior: {formatRevenueCop(activationRevenuePeriods.previousMonth)}
            </p>
            <p style={{ margin: '3px 0 0', color: '#fde68a', fontSize: '10px' }}>
              Variación: {formatRevenueVariation(activationRevenuePeriods.currentMonth || 0, activationRevenuePeriods.previousMonth || 0)}
            </p>
          </div>
          <div style={{ backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '7px', padding: '9px' }}>
            <span style={{ color: '#cbd5e1', fontSize: '10px' }}>Año actual vs. anterior</span>
            <p style={{ margin: '5px 0 0', color: '#fbbf24', fontSize: '12px', fontWeight: 'bold' }}>
              Actual: {formatRevenueCop(activationRevenuePeriods.currentYear)}
            </p>
            <p style={{ margin: '3px 0 0', color: '#94a3b8', fontSize: '10px' }}>
              Anterior: {formatRevenueCop(activationRevenuePeriods.previousYear)}
            </p>
          </div>
        </div>
        {activationRevenueLoading && <p style={{ color: '#94a3b8', fontSize: '10px' }}>Actualizando movimientos…</p>}
        {activationRevenueError && <p role="alert" style={{ color: '#fca5a5', fontSize: '11px' }}>{activationRevenueError}</p>}
        <form onSubmit={generateActivationPin} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px', marginTop: '12px' }}>
          <label style={{ color: '#cbd5e1', fontSize: '10px' }}>Días del PIN
            <input type="number" list="activation-pin-day-options" min="1" step="1" value={activationDays} onChange={event => setActivationDays(event.target.value)} aria-label="Días del PIN" required style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', padding: '7px', borderRadius: '5px' }} />
            <datalist id="activation-pin-day-options">{[30, 60, 90, 180, 365].map(days => <option key={days} value={days} />)}</datalist>
          </label>
          <label style={{ color: '#cbd5e1', fontSize: '10px' }}>Tipo de plan
            <select value={activationPlanType} onChange={event => setActivationPlanType(event.target.value)} aria-label="Tipo de plan del PIN" style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', padding: '7px', borderRadius: '5px' }}>
              <option value="shop">Barbería administrada</option>
              <option value="independent">Barbero independiente</option>
            </select>
          </label>
          <label style={{ color: '#cbd5e1', fontSize: '10px' }}>Valor en COP
            <input type="number" min="1" step="1" value={activationPriceCop} onChange={event => setActivationPriceCop(event.target.value)} aria-label="Valor COP del PIN" required style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', padding: '7px', borderRadius: '5px' }} />
          </label>
          <button type="submit" disabled={!supabaseConfigured || !platformDeveloperConfig || platformDeveloperConfig.dev_safe_mode_triggered === true || activationPinSaving} style={{ alignSelf: 'end', backgroundColor: '#a16207', color: '#fff', border: 0, borderRadius: '5px', padding: '8px', fontWeight: 'bold', cursor: activationPinSaving ? 'wait' : 'pointer' }}>
            {activationPinSaving ? 'Generando…' : 'Generar PIN'}
          </button>
        </form>
        {platformDeveloperConfig?.dev_safe_mode_triggered === true && <p role="alert" style={{ color: '#fde68a', fontSize: '11px' }}>Modo seguro activo: la generación y el canje de nuevos PIN están bloqueados.</p>}
        {activationPinError && <p role="alert" style={{ color: '#fca5a5', fontSize: '11px' }}>{activationPinError}</p>}
        {generatedPin && (
          <div role="status" style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '9px', flexWrap: 'wrap' }}>
            <strong style={{ color: '#86efac', fontSize: '12px' }}>PIN generado:</strong>
            <code style={{ color: '#fef3c7', backgroundColor: '#020617', padding: '6px 8px', borderRadius: '4px' }}>{generatedPin}</code>
            <button type="button" onClick={copyGeneratedPin} style={{ backgroundColor: '#334155', color: '#fbbf24', border: 0, borderRadius: '4px', padding: '5px 8px', cursor: 'pointer' }}>Copiar PIN</button>
          </div>
        )}
      </section>

      <section style={{ backgroundColor: '#0f172a', border: '1px solid #a855f7', padding: '16px', borderRadius: '12px' }}>
        <h3 style={{ margin: '0 0 8px', color: '#d8b4fe', fontSize: '14px' }}>Canje de PIN</h3>
        <form onSubmit={redeemCode} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '8px' }}>
          <input value={activationCode} onChange={event => setActivationCode(event.target.value)} aria-label="PIN de activación" placeholder="PIN prepago" required style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          <select value={activationTarget} onChange={event => setActivationTarget(event.target.value)} aria-label="Cuenta para activar" required style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }}>
            <option value="">Selecciona una cuenta</option>
            {activationTargets.map(target => <option key={`${target.kind}|${target.id}`} value={`${target.kind}|${target.id}`}>{target.name} · {target.kind === 'tenant' ? 'Sede' : 'Perfil'}</option>)}
          </select>
          <button type="submit" disabled={!supabaseConfigured || !platformDeveloperConfig || platformControlsBusy || platformDeveloperConfig?.dev_safe_mode_triggered === true} style={{ backgroundColor: '#7e22ce', color: '#fff', border: 0, borderRadius: '6px', padding: '8px', fontWeight: 'bold', cursor: platformControlsBusy ? 'wait' : 'pointer' }}>
            {platformControlsBusy ? 'Procesando…' : 'Canjear PIN'}
          </button>
        </form>
        {platformDeveloperConfig?.dev_safe_mode_triggered === true && <p role="alert" style={{ color: '#fde68a', fontSize: '11px' }}>Aviso institucional: el modo seguro está activo. Se bloquean canjes hasta que vuelva a entrar el desarrollador.</p>}
        {platformControlsError && <p role="alert" style={{ color: '#fca5a5', fontSize: '11px' }}>{platformControlsError}</p>}
        {platformControlsMessage && <p role="status" style={{ color: '#86efac', fontSize: '11px' }}>{platformControlsMessage}</p>}
      </section>

      <section style={{ backgroundColor: '#0f172a', border: '1px solid #0ea5e9', padding: '16px', borderRadius: '12px' }}>
        <h3 style={{ margin: '0 0 8px', color: '#7dd3fc', fontSize: '14px' }}>Avisos de Plataforma</h3>
        <p style={{ margin: '0 0 10px', color: '#94a3b8', fontSize: '11px' }}>Los avisos informan a sus destinatarios y nunca bloquean sus operaciones.</p>
        <form onSubmit={savePlatformNotice} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '8px' }}>
          <input value={noticeTitle} onChange={event => setNoticeTitle(event.target.value)} placeholder="Título del aviso" aria-label="Título del aviso" required style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          <select value={noticeLevel} onChange={event => setNoticeLevel(event.target.value)} aria-label="Nivel del aviso" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }}>
            <option value="info">Informativo</option><option value="warning">Advertencia</option><option value="urgent">Urgente</option>
          </select>
          <select value={noticeScope} onChange={event => setNoticeScope(event.target.value)} aria-label="Destinatarios del aviso" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }}>
            <option value="all">Todos</option><option value="tenant">Sede específica</option><option value="user">Usuario específico</option>
          </select>
          {noticeScope === 'tenant' && <select value={noticeTenantId} onChange={event => setNoticeTenantId(event.target.value)} aria-label="Sede destinataria" required style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }}>
            <option value="">Selecciona una sede</option>{tenantsDeBarberia.map(tenant => <option key={tenant.id} value={tenant.id}>{tenant.nombreBarberia}</option>)}
          </select>}
          {noticeScope === 'user' && <select value={noticeUserId} onChange={event => setNoticeUserId(event.target.value)} aria-label="Usuario destinatario" required style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }}>
            <option value="">Selecciona un usuario</option>
            {[...barberos, ...perfilesIndependientes].filter(account => account.authUserId).map(account => <option key={account.authUserId} value={account.authUserId}>{account.nombre || account.nombreBarberia} · {account.username}</option>)}
          </select>}
          <textarea value={noticeMessage} onChange={event => setNoticeMessage(event.target.value)} placeholder="Mensaje del aviso" aria-label="Mensaje del aviso" required rows={2} style={{ gridColumn: '1 / -1', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px', resize: 'vertical' }} />
          <button type="submit" disabled={!supabaseConfigured || platformNoticeSaving} style={{ gridColumn: '1 / -1', backgroundColor: '#0284c7', color: '#fff', border: 0, borderRadius: '6px', padding: '8px', fontWeight: 'bold', cursor: platformNoticeSaving ? 'wait' : 'pointer' }}>{platformNoticeSaving ? 'Guardando…' : 'Crear y activar aviso'}</button>
        </form>
        {platformNoticesError && <p role="alert" style={{ color: '#fca5a5', fontSize: '11px' }}>{platformNoticesError}</p>}
        <div style={{ display: 'grid', gap: '6px', marginTop: '10px' }}>
          {!platformNotices.length && <p style={{ margin: 0, color: '#94a3b8', fontSize: '11px' }}>No hay avisos de plataforma registrados.</p>}
          {platformNotices.map(notice => (
            <div key={notice.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap', backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '6px', padding: '8px' }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <strong style={{ display: 'block', color: '#e2e8f0', fontSize: '11px' }}>{notice.title}</strong>
                <p style={{ margin: '4px 0', color: '#cbd5e1', fontSize: '11px', whiteSpace: 'pre-wrap' }}>{notice.message}</p>
                <span style={{ color: '#94a3b8', fontSize: '10px' }}>
                  Alcance: {notice.scope || notice.target_scope || '—'}
                  {(notice.target_tenant_id || notice.target_user_id || notice.target_id)
                    ? ` · Destinatario: ${notice.target_tenant_id || notice.target_user_id || notice.target_id}`
                    : ''}
                  {` · Estado: ${notice.is_active ? 'Activo' : 'Inactivo'}`}
                </span>
              </div>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                <button type="button" disabled={platformNoticeSaving} onClick={() => togglePlatformNotice(notice)} style={{ backgroundColor: notice.is_active ? '#78350f' : '#065f46', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 8px', cursor: platformNoticeSaving ? 'wait' : 'pointer' }}>{notice.is_active ? 'Desactivar' : 'Activar'}</button>
                <button type="button" disabled={platformNoticeSaving} aria-label={`Eliminar aviso: ${notice.title}`} onClick={() => deletePlatformNotice(notice)} style={{ backgroundColor: '#7f1d1d', color: '#fecaca', border: 0, borderRadius: '4px', padding: '5px 8px', cursor: platformNoticeSaving ? 'wait' : 'pointer' }}>Eliminar</button>
              </div>
            </div>
          ))}
        </div>
      </section>

      <details style={{ backgroundColor: '#0f172a', border: '1px solid #f59e0b', borderRadius: '12px' }}>
        <summary style={{ padding: '16px', color: '#fbbf24', fontSize: '14px', fontWeight: 'bold', cursor: 'pointer' }}>
          Novedades de barberos ({barberNews.filter(event => !hiddenBarberNewsIds.includes(event.id)).length})
        </summary>
      <section style={{ padding: '0 16px 16px' }}>
        {barberNewsError && <p role="alert" style={{ color: '#fca5a5', fontSize: '11px' }}>{barberNewsError}</p>}
        {!barberNews.some(event => !hiddenBarberNewsIds.includes(event.id)) && !barberNewsError && <p style={{ color: '#94a3b8', fontSize: '11px' }}>No hay altas o bajas visibles.</p>}
        <div style={{ display: 'grid', gap: '6px' }}>
          {barberNews.filter(event => !hiddenBarberNewsIds.includes(event.id)).map(event => {
            const details = typeof event.details_before_after === 'string'
              ? (() => { try { return JSON.parse(event.details_before_after); } catch { return {}; } })()
              : (event.details_before_after || {});
            const after = details.after || {};
            const targetName = details.target_name || after.display_name || after.name || details.extra?.target_name || details.target_id || 'Barbero';
            const tenantName = tenants.find(tenant => tenant.id === event.tenant_id)?.nombreBarberia || 'Sede no identificada';
            const isSeen = seenBarberNewsIds.includes(event.id);
            const isDeletion = event.action_type.includes('deleted') || Boolean(after.disabled_at);
            const isReactivation = details.reactivated === true;
            return (
              <div key={event.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', backgroundColor: '#020617', border: `1px solid ${isReactivation ? '#059669' : '#334155'}`, borderRadius: '6px', padding: '8px' }}>
                <span style={{ color: isSeen ? '#94a3b8' : '#fde68a', fontSize: '11px' }}>
                  {isReactivation ? 'Reingreso/reactivado' : isDeletion ? 'Baja' : 'Alta'}: {targetName} · {tenantName} · {event.created_at ? new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(event.created_at)) : ''}
                </span>
                {isReactivation && <strong role="status" style={{ width: '100%', color: '#86efac', fontSize: '10px' }}>Aviso: un perfil que había sido dado de baja volvió a activarse.</strong>}
                <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
                  {!isSeen && <button type="button" onClick={() => markBarberNewsSeen(event.id)} style={{ flexShrink: 0, backgroundColor: '#334155', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 8px', cursor: 'pointer', fontSize: '10px' }}>Marcar vista</button>}
                  {isSeen && <span style={{ color: '#94a3b8', fontSize: '10px', padding: '5px' }}>Vista</span>}
                  <button type="button" aria-label={`Ocultar novedad ${targetName}`} onClick={() => hideBarberNews(event.id)} style={{ backgroundColor: '#475569', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 8px', cursor: 'pointer', fontSize: '10px' }}>Ocultar</button>
                  <button type="button" aria-label={`Eliminar novedad ${targetName}`} disabled={!supabaseConfigured || barberNewsDeletingId === event.id} onClick={() => deleteBarberNews(event.id)} style={{ backgroundColor: '#7f1d1d', color: '#fecaca', border: 0, borderRadius: '4px', padding: '5px 8px', cursor: barberNewsDeletingId === event.id ? 'wait' : 'pointer', fontSize: '10px' }}>
                    {barberNewsDeletingId === event.id ? 'Eliminando…' : 'Eliminar'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>
      </details>

      <div style={{ backgroundColor: '#0f172a', border: '1px solid #059669', padding: '16px', borderRadius: '12px' }}>
        <h3 style={{ margin: '0 0 8px 0', color: '#34d399', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <MessageCircle style={{ width: '16px', height: '16px' }} /> Identidad de la plataforma y WhatsApp de soporte
        </h3>
        <p style={{ fontSize: '11px', color: '#94a3b8', margin: '0 0 10px 0' }}>El nombre del proyecto es global y solo se modifica desde esta consola; el nombre de cada barbería se administra por separado.</p>
        <form onSubmit={handleWhatsappSave} style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <input
            type="text"
            value={nombrePlataforma}
            onChange={(e) => setNombrePlataforma(e.target.value)}
            placeholder="Nombre de la plataforma"
            aria-label="Nombre de la plataforma"
            style={{ flex: 1, backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '12px', minWidth: '200px' }}
          />
          <input 
            type="text" 
            value={whatsapp} 
            onChange={(e) => setWhatsapp(e.target.value)} 
            placeholder="Ej: 573001234567" 
            aria-label="WhatsApp de soporte"
            style={{ flex: 1, backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '12px', minWidth: '200px' }} 
            required 
          />
          <button type="submit" style={{ backgroundColor: '#059669', color: '#fff', fontWeight: 'bold', padding: '8px 16px', borderRadius: '6px', border: 'none', cursor: 'pointer', fontSize: '12px' }}>Guardar cambios</button>
        </form>
      </div>

      <div style={{ backgroundColor: '#0f172a', border: '1px solid #b45309', padding: '16px', borderRadius: '12px' }}>
        <h3 style={{ margin: '0 0 8px 0', color: '#fbbf24', fontSize: '14px' }}>Limpieza Trimestral Automática</h3>
        <p style={{ fontSize: '11px', color: '#cbd5e1', margin: '0 0 10px 0' }}>
          Calendario fijo: 1 de enero, abril, julio y octubre a las 02:00 (hora de Supabase). Procesa registros con más de {systemSettings.retention_months} meses y conserva el historial financiero consolidado.
        </p>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          <button
            type="button"
            role="switch"
            aria-label="Limpieza Trimestral Automática"
            aria-checked={Boolean(systemSettings.auto_cleanup_enabled)}
            disabled={!supabaseConfigured || systemSettingsLoading || systemSettingsSaving}
            onClick={handleToggleAutomaticCleanup}
            style={{ width: '48px', height: '26px', padding: '3px', border: 0, borderRadius: '999px', backgroundColor: systemSettings.auto_cleanup_enabled ? '#059669' : '#475569', cursor: !supabaseConfigured || systemSettingsLoading || systemSettingsSaving ? 'not-allowed' : 'pointer', opacity: !supabaseConfigured || systemSettingsLoading || systemSettingsSaving ? 0.6 : 1, transition: 'background-color 150ms ease' }}
          >
            <span aria-hidden="true" style={{ display: 'block', width: '20px', height: '20px', borderRadius: '50%', backgroundColor: '#fff', transform: systemSettings.auto_cleanup_enabled ? 'translateX(22px)' : 'translateX(0)', transition: 'transform 150ms ease' }} />
          </button>
          <strong style={{ color: systemSettings.auto_cleanup_enabled ? '#34d399' : '#cbd5e1', fontSize: '12px' }}>
            {systemSettingsLoading ? 'Cargando estado…' : systemSettings.auto_cleanup_enabled ? 'Activada' : 'Desactivada'}
          </strong>
          <span style={{ color: '#94a3b8', fontSize: '11px' }}>
            Última ejecución: {systemSettings.last_cleanup_at
              ? new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(systemSettings.last_cleanup_at))
              : 'Sin ejecuciones registradas'}
          </span>
        </div>
        {!supabaseConfigured && <p style={{ color: '#fbbf24', fontSize: '11px', margin: '8px 0 0' }}>Configura Supabase para administrar esta opción.</p>}
        {systemSettingsError && <p role="alert" style={{ color: '#fca5a5', fontSize: '11px', margin: '8px 0 0' }}>{systemSettingsError}</p>}
        {systemSettingsSaving && <p style={{ color: '#94a3b8', fontSize: '11px', margin: '8px 0 0' }}>Guardando configuración…</p>}
      </div>

      {supabaseConfigured && <div style={{ backgroundColor: '#0f172a', border: '1px solid #b45309', padding: '16px', borderRadius: '12px' }}>
        <h3 style={{ margin: '0 0 8px 0', color: '#fbbf24', fontSize: '14px' }}>Limpieza manual de citas antiguas</h3>
        <p style={{ fontSize: '11px', color: '#94a3b8', margin: '0 0 10px 0' }}>Consolida las citas completadas y elimina registros vencidos según los meses de retención configurados.</p>
        <button type="button" onClick={handleManualCleanup} disabled={cleanupRunning} style={{ backgroundColor: '#b45309', color: '#fff', fontWeight: 'bold', padding: '8px 16px', borderRadius: '6px', border: 'none', cursor: cleanupRunning ? 'wait' : 'pointer', fontSize: '12px', opacity: cleanupRunning ? 0.7 : 1 }}>
          {cleanupRunning ? 'Ejecutando...' : 'Ejecutar limpieza ahora'}
        </button>
      </div>}

      {accountEmailsError && <p role="alert" style={{ color: '#fca5a5', fontSize: '11px' }}>{accountEmailsError}</p>}
      <div id="developer-global-accounts" style={{ scrollMarginTop: '80px' }}>
        <DeveloperGlobalAccounts
          tenants={tenants.map(withAccountEmail)}
          barbers={barberos.map(withAccountEmail)}
          independentProfiles={perfilesIndependientes.map(withAccountEmail)}
          appointments={citas}
          currentTime={currentTime}
          canDelete={supabaseConfigured}
          onRenewSubscription={handleRenewSubscription}
          onToggleStatus={handleGlobalAccountStatus}
          onToggleSelfManagementAccess={(account, enabled) => onToggleTenantSelfManagement(account.id, enabled)}
          onToggleManualLock={handleManualAccountLock}
          onToggleAutoExpirationExempt={handleToggleAutoExpirationExempt}
          onHardDelete={handleHardDeleteAccount}
          onViewTenant={accederTenantTiempoReal}
          onViewIndependent={accederIndependienteTiempoReal}
          onViewBarber={accederBarberoTiempoReal}
          productionShieldEnabled={systemSettings.production_shield_enabled}
          onToggleProductionShield={supabaseConfigured && !systemSettingsLoading ? handleToggleProductionShield : null}
          shieldSaving={systemSettingsSaving}
          shieldError={systemSettingsError}
          saasPlans={saasPlans}
          saasModuleOptions={SAAS_FEATURE_MODULES}
          getPlanComponents={getSaasPlanComponents}
          getAccountModules={getAccountSaasModules}
        />
      </div>

      {!supabaseConfigured && <div style={{ backgroundColor: '#0f172a', border: '1px solid #3b82f6', padding: '16px', borderRadius: '12px' }}>
        <h3 style={{ margin: '0 0 8px 0', color: '#60a5fa', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <Key style={{ width: '16px', height: '16px' }} /> Cambiar mis Credenciales de Desarrollador (SuperAdmin)
        </h3>
        <p style={{ fontSize: '11px', color: '#94a3b8', margin: '0 0 10px 0' }}>Modifica tu usuario y contraseña de acceso root de forma segura.</p>
        <form onSubmit={handleGuardarCredencialesSuperAdmin} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px' }}>
          <div>
            <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>Nombre / Título:</label>
            <input type="text" value={nuevoSuperNombre} onChange={(e) => setNuevoSuperNombre(e.target.value)} style={{ width: '100%', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px', boxSizing: 'border-box' }} required />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>Nuevo Usuario Root:</label>
            <input type="text" value={nuevoSuperUser} onChange={(e) => setNuevoSuperUser(e.target.value)} style={{ width: '100%', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px', boxSizing: 'border-box' }} required />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '11px', color: '#cbd5e1', marginBottom: '4px' }}>Nueva Contraseña Root:</label>
            <input type="password" value={nuevoSuperPass} onChange={(e) => setNuevoSuperPass(e.target.value)} style={{ width: '100%', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px', boxSizing: 'border-box' }} required />
          </div>
          <div style={{ gridColumn: '1 / -1', marginTop: '4px' }}>
            <button type="submit" style={{ backgroundColor: '#3b82f6', color: '#fff', fontWeight: 'bold', padding: '8px 16px', borderRadius: '6px', border: 'none', cursor: 'pointer', fontSize: '12px' }}>Actualizar Mis Credenciales Root</button>
          </div>
        </form>
      </div>}

      {supabaseConfigured && <div style={{ backgroundColor: '#0f172a', border: '1px solid #3b82f6', padding: '16px', borderRadius: '12px' }}>
        <h3 style={{ margin: '0 0 8px 0', color: '#60a5fa', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <Key style={{ width: '16px', height: '16px' }} /> Cambiar mi contraseña de desarrollador
        </h3>
        <p style={{ fontSize: '11px', color: '#94a3b8', margin: '0 0 10px 0' }}>La contraseña se actualiza en tu cuenta personal de acceso.</p>
        <form onSubmit={handleCambiarClaveDesarrollador} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px' }}>
          <input type="password" autoComplete="new-password" aria-label="Nueva contraseña de desarrollador" placeholder="Nueva contraseña (mínimo 8 caracteres)" value={nuevaClaveDesarrollador} onChange={(e) => setNuevaClaveDesarrollador(e.target.value)} minLength={8} required style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          <input type="password" autoComplete="new-password" aria-label="Confirmar contraseña de desarrollador" placeholder="Confirmar nueva contraseña" value={confirmarClaveDesarrollador} onChange={(e) => setConfirmarClaveDesarrollador(e.target.value)} minLength={8} required style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          <button type="submit" style={{ backgroundColor: '#3b82f6', color: '#fff', fontWeight: 'bold', padding: '8px 16px', borderRadius: '6px', border: 'none', cursor: 'pointer', fontSize: '12px' }}>Actualizar contraseña</button>
        </form>
      </div>}

      <section style={{ backgroundColor: '#0f172a', border: '1px solid #7c3aed', padding: '16px', borderRadius: '12px' }}>
        <h3 style={{ margin: '0 0 8px', color: '#c4b5fd', fontSize: '14px' }}>Catálogo privado de Planes SaaS y Cupos</h3>
        <p style={{ margin: '0 0 10px', color: '#94a3b8', fontSize: '11px' }}>Solo el Desarrollador ve el catálogo completo. Las cuentas reciben únicamente su membresía asignada.</p>
        <form onSubmit={handleCreateSaasPlan} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px' }}>
          <input aria-label="Nombre del plan SaaS" value={newSaasPlan.name} onChange={event => setNewSaasPlan(current => ({ ...current, name: event.target.value }))} placeholder="Nombre comercial del plan" required style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          <select aria-label="Rol objetivo del plan" value={newSaasPlan.target_role} onChange={event => setNewSaasPlan(current => ({
            ...current,
            target_role: event.target.value,
            components: getSaasProfileDefaults(current.profile, event.target.value)
          }))} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }}>
            <option value="barbershop">Barbería / sede</option>
            <option value="independent">Barbero independiente</option>
          </select>
          <select aria-label="Perfil base del plan" value={newSaasPlan.profile} onChange={event => setNewSaasPlan(current => ({
            ...current,
            profile: event.target.value,
            components: getSaasProfileDefaults(event.target.value, current.target_role)
          }))} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }}>
            <option value="premium">Perfil Premium</option>
            <option value="basic">Perfil Básico</option>
            <option value="personal">Perfil Personal</option>
          </select>
          <input aria-label="Duración en días" type="number" min="1" max="3650" value={newSaasPlan.duration_days} onChange={event => setNewSaasPlan(current => ({ ...current, duration_days: event.target.value }))} required placeholder="Duración (días)" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          <input aria-label="Cupo máximo de barberos del plan" type="number" min="1" value={newSaasPlan.max_barbers} onChange={event => setNewSaasPlan(current => ({ ...current, max_barbers: event.target.value }))} required placeholder="Cupo barberos" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          <input aria-label="Precio del plan en COP" type="number" min="0" value={newSaasPlan.price_cop} onChange={event => setNewSaasPlan(current => ({ ...current, price_cop: event.target.value }))} required placeholder="Precio COP" style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          <SaasFeatureColumns
            role={newSaasPlan.target_role}
            labelSuffix="del plan"
            modules={saasPlanComponentsForForm.modules}
            onChange={modules => setNewSaasPlan(current => ({
              ...current,
              components: { ...saasPlanComponentsForForm, modules }
            }))}
          />
          {newSaasPlan.target_role === 'independent' && (
            <label style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: '6px', color: '#cbd5e1', fontSize: '11px' }}>
              <input
                type="checkbox"
                aria-label="Espacio de insumos del plan"
                checked={saasPlanComponentsForForm.suppliesEnabled}
                onChange={event => setNewSaasPlan(current => ({
                  ...current,
                  components: {
                    ...saasPlanComponentsForForm,
                    suppliesEnabled: event.target.checked
                  }
                }))}
              />
              Espacio de insumos
            </label>
          )}
          <button type="submit" disabled={!supabaseConfigured || saasPlanSaving} style={{ backgroundColor: '#7c3aed', color: '#fff', fontWeight: 'bold', padding: '8px', borderRadius: '6px', border: 'none', cursor: saasPlanSaving ? 'wait' : 'pointer', fontSize: '11px' }}>
            {saasPlanSaving ? 'Guardando…' : editingSaasPlanId ? 'Guardar cambios del plan' : 'Crear plan SaaS'}
          </button>
          {editingSaasPlanId && (
            <button type="button" onClick={handleCancelSaasPlanEdit} disabled={saasPlanSaving} style={{ backgroundColor: '#334155', color: '#fff', padding: '8px', borderRadius: '6px', border: 'none', cursor: 'pointer', fontSize: '11px' }}>
              Cancelar edición
            </button>
          )}
        </form>
        {!supabaseConfigured && <p style={{ color: '#fbbf24', fontSize: '11px' }}>Conecta Supabase para administrar el catálogo privado.</p>}
        {saasPlansLoading && <p style={{ color: '#94a3b8', fontSize: '11px' }}>Cargando planes…</p>}
        {saasPlansError && <p role="alert" style={{ color: '#fca5a5', fontSize: '11px' }}>{saasPlansError}</p>}
        <div style={{ display: 'grid', gap: '12px', marginTop: '10px' }}>
          {[
            { role: 'barbershop', label: 'Perfiles administrados (ADM)' },
            { role: 'independent', label: 'Perfiles independientes' }
          ].map(group => (
            <section key={group.role} aria-label={group.label} style={{ display: 'grid', gap: '8px', border: '1px solid #334155', borderRadius: '8px', padding: '10px' }}>
              <h4 style={{ color: '#e2e8f0', fontSize: '12px', margin: 0 }}>{group.label}</h4>
              {['basic', 'superior', 'custom'].map(tier => {
                const tierPlans = saasPlans.filter(plan => (
                  plan.target_role === group.role
                  && (getSaasPlanComponents(plan, group.role).tier || 'custom') === tier
                ));
                if (!tierPlans.length) return null;
                const title = tier === 'basic' ? 'Básico' : tier === 'superior' ? 'Superior' : 'Personalizado';
                return (
                  <div key={tier} style={{ display: 'grid', gap: '5px' }}>
                    <strong style={{ color: '#a5b4fc', fontSize: '10px' }}>{title}</strong>
                    {tierPlans.map(plan => {
                      const components = getSaasPlanComponents(plan, group.role);
                      return (
                        <div key={plan.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', alignItems: 'center', backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '6px', padding: '8px', color: '#cbd5e1', fontSize: '11px' }}>
                          <div>
                            {plan.name} · {plan.duration_days} días · cupo {plan.max_barbers} · {Number(plan.price_cop).toLocaleString('es-CO')} COP
                            <span style={{ display: 'block', marginTop: '4px', color: '#a5b4fc', fontSize: '10px' }}>
                              Componentes: {getSaasModulesForRole(group.role)
                                .map(({ key, label }) => `${label}: ${
                                  getSaasModuleState(components.modules, key) === 'active'
                                    ? 'Activo'
                                    : getSaasModuleState(components.modules, key) === 'locked'
                                      ? 'Candado'
                                      : 'Oculto'
                                }`)
                                .join(', ') || 'Sin módulos'}
                              {group.role === 'independent' && (components.suppliesEnabled ? ' · Espacio de insumos' : ' · Sin espacio de insumos')}
                            </span>
                          </div>
                          <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
                            <button type="button" aria-label={`Editar plan ${plan.name}`} disabled={saasPlanSaving} onClick={() => handleEditSaasPlan(plan)} style={{ backgroundColor: '#1d4ed8', color: '#dbeafe', border: 0, borderRadius: '4px', padding: '5px 8px', cursor: 'pointer' }}>Editar</button>
                            <button type="button" disabled={saasPlanSaving} onClick={() => handleDeleteSaasPlan(plan)} style={{ backgroundColor: '#7f1d1d', color: '#fecaca', border: 0, borderRadius: '4px', padding: '5px 8px', cursor: 'pointer' }}>Eliminar</button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </section>
          ))}
          {!saasPlansLoading && !saasPlans.length && <span style={{ color: '#94a3b8', fontSize: '11px' }}>No hay planes registrados.</span>}
        </div>
      </section>

      <div style={{ backgroundColor: '#0f172a', border: '1px solid #f59e0b', padding: '16px', borderRadius: '12px' }}>
        <h3 style={{ margin: '0 0 10px 0', color: '#fbbf24', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <PlusSquare style={{ width: '16px', height: '16px' }} /> Crear Nueva Barbería / Sede SaaS (Con Credenciales de Administrador Propias)
        </h3>
        <form onSubmit={handleCrearTenant} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px' }}>
          <input type="text" placeholder="Nombre de la barbería (opcional)" value={nuevoNombreBarberia} onChange={(e) => setNuevoNombreBarberia(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          <input type="text" placeholder="Propietario / Admin (opcional)" value={nuevoDuenoBarberia} onChange={(e) => setNuevoDuenoBarberia(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          {!supabaseConfigured && <input type="text" placeholder="Usuario login admin (opcional)" value={nuevoUserTenant} onChange={(e) => setNuevoUserTenant(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />}
          <input type="email" aria-label="Correo de acceso del administrador" placeholder="Correo de acceso del administrador" value={nuevoEmailTenant} onChange={(e) => setNuevoEmailTenant(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} required />
          <input type="password" placeholder="Contraseña admin" value={nuevoPassTenant} onChange={(e) => setNuevoPassTenant(e.target.value)} autoComplete="new-password" minLength={8} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} required />
          <input type="text" placeholder="WhatsApp contacto" value={nuevoWpBarberia} onChange={(e) => setNuevoWpBarberia(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          <SubscriptionPlanSelector value={newTenantPlan} onChange={setNewTenantPlan} label="Plan inicial de la sede" />
          <select aria-label="Plan SaaS para sede" value={newTenantSaasPlanId} onChange={event => applySaasPlanToForm('barbershop', event.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }}>
            <option value="">Plan personalizado</option>
            {saasPlans.filter(plan => plan.target_role === 'barbershop').map(plan => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
          </select>
          <label style={{ color: '#cbd5e1', fontSize: '11px' }}>Barberos incluidos<input aria-label="Barberos incluidos para sede" type="number" min="1" value={newTenantMaxBarbers} onChange={event => setNewTenantMaxBarbers(event.target.value)} style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px' }} /></label>
          <label style={{ color: '#cbd5e1', fontSize: '11px' }}>Precio acordado COP<input aria-label="Precio sede COP" type="number" min="0" value={newTenantPriceCop} onChange={event => setNewTenantPriceCop(event.target.value)} style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px' }} /></label>
          <label style={{ color: '#cbd5e1', fontSize: '11px', display: 'flex', alignItems: 'center', gap: '6px' }}><input type="checkbox" checked={newTenantShowPlanInfo} onChange={event => setNewTenantShowPlanInfo(event.target.checked)} /> Mostrar botón / opción de planes y membresía</label>
          <SaasFeatureColumns role="barbershop" modules={newTenantFeatureModules} labelSuffix="para sede nueva" onChange={setNewTenantFeatureModules} />
          <button type="submit" style={{ backgroundColor: '#f59e0b', color: '#020617', fontWeight: 'bold', padding: '8px', borderRadius: '6px', border: 'none', cursor: 'pointer', fontSize: '11px', gridColumn: '1 / -1' }}>Registrar Barbería SaaS</button>
        </form>
      </div>

      <div style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.3)', padding: '16px', borderRadius: '12px' }}>
        <h3 style={{ margin: '0 0 10px 0', color: '#fbbf24', fontSize: '14px' }}>Control SaaS: Sedes Registradas, Temporizadores y Acceso de Administrador</h3>
        {tenantSelfManagementError && <p role="alert" style={{ color: '#fca5a5', fontSize: '11px' }}>{tenantSelfManagementError}</p>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {tenantsDeBarberia.map(t => (
            <div key={t.id} style={{ backgroundColor: '#020617', padding: '14px', borderRadius: '8px', border: '1px solid #334155', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                <div>
                  <span style={{ fontSize: '13px', color: '#fff', fontWeight: 'bold' }}>{t.nombreBarberia} ({t.dueno})</span>
                  <p style={{ fontSize: '10px', color: '#a5b4fc', margin: '2px 0 0 0' }}>Código para clientes: <strong>{t.codigoPublico || t.id}</strong></p>
                  <DirectBookingLinkButton codigo={t.codigoPublico || t.id} />
                  <p style={{ fontSize: '10px', color: '#fbbf24', margin: '2px 0 0 0' }}>
                    {supabaseConfigured ? 'Acceso de administrador administrado por Supabase.' : <>Usuario Admin: <strong>{t.usernameAdmin || 'admin'}</strong> · La contraseña no se muestra.</>}
                  </p>
                  {supabaseConfigured && <p style={{ fontSize: '10px', color: '#94a3b8', margin: '2px 0 0 0' }}>Correo de acceso: {accountEmailsByUserId[t.authUserId] || t.email || 'No disponible'}</p>}
                  <p style={{ fontSize: '10px', color: '#38bdf8', margin: '2px 0 0 0' }}>Suscripción: <strong>{etiquetaSuscripcion(t, currentTime)}</strong> ({t.estadoLicencia}){t.bloqueadoDesarrollador ? ' · Bloqueo de mantenimiento activo' : ''} · {inactivoPorDias(t, currentTime) ? 'Sin actividad ≥30 días' : 'Actividad reciente'}</p>
                  <p style={{ fontSize: '10px', color: t.barberSelfManagementEnabled ? '#86efac' : '#94a3b8', margin: '2px 0 0 0' }}>
                    Permiso de autogestión / nivel superior: <strong>{t.barberSelfManagementEnabled ? 'Habilitado' : 'Deshabilitado'}</strong>
                  </p>
                </div>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    aria-label={`${t.barberSelfManagementEnabled ? 'Desactivar' : 'Activar'} permiso de autogestión de ${t.nombreBarberia}`}
                    onClick={() => toggleTenantSelfManagement(t)}
                    disabled={tenantSelfManagementSavingId === t.id}
                    style={{ backgroundColor: t.barberSelfManagementEnabled ? '#475569' : '#1d4ed8', color: '#fff', border: 'none', padding: '5px 8px', borderRadius: '6px', cursor: tenantSelfManagementSavingId === t.id ? 'wait' : 'pointer', fontSize: '10px', fontWeight: 'bold' }}
                  >
                    {tenantSelfManagementSavingId === t.id ? 'Guardando…' : t.barberSelfManagementEnabled ? 'Desactivar sede' : 'Activar sede'}
                  </button>
                  <button type="button" onClick={() => accederTenantTiempoReal(t)} style={{ backgroundColor: '#3b82f6', color: '#fff', border: 'none', padding: '5px 8px', borderRadius: '6px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>Ver</button>
                  <button type="button" onClick={() => iniciarEdicionTenant(t)} style={{ backgroundColor: '#f59e0b', color: '#020617', border: 'none', padding: '5px 8px', borderRadius: '6px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>{supabaseConfigured ? 'Editar nombre' : 'Editar Clave Admin'}</button>
                  <button type="button" onClick={() => iniciarEdicionMembresia(t, 'tenant')} style={{ backgroundColor: '#7c3aed', color: '#fff', border: 'none', padding: '5px 8px', borderRadius: '6px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>Plan / interfaz</button>
                  {previousMembershipConfigs[`tenant:${t.id}`] && <button type="button" onClick={() => handleEmergencyMembershipRevert(t, 'tenant')} style={{ backgroundColor: '#991b1b', color: '#fff', border: '1px solid #f87171', padding: '5px 8px', borderRadius: '6px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>Reversión de Emergencia</button>}
                  {supabaseConfigured && t.authUserId && <button type="button" onClick={() => { setCuentaRestableciendoId(t.authUserId); setNuevaClaveCuenta(''); }} style={{ backgroundColor: '#3b82f6', color: '#fff', border: 'none', padding: '5px 8px', borderRadius: '6px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>Restablecer clave</button>}
                  {t.authUserId && <button type="button" onClick={() => toggleManualLockFromDeveloperCard({ kind: 'tenant', id: t.id, userId: t.authUserId }, !Boolean(t.accessDisabled))} disabled={manualAccountLockBusyKey === `tenant:${t.id}`} style={{ backgroundColor: t.accessDisabled ? '#065f46' : '#7f1d1d', color: '#fff', border: 'none', padding: '5px 8px', borderRadius: '6px', cursor: manualAccountLockBusyKey === `tenant:${t.id}` ? 'wait' : 'pointer', fontSize: '10px', fontWeight: 'bold' }}>{manualAccountLockBusyKey === `tenant:${t.id}` ? 'Guardando…' : t.accessDisabled ? 'Desbloquear cuenta' : 'Bloquear cuenta'}</button>}
                  <button type="button" onClick={() => togglePausarTenant(t.id)} style={{ backgroundColor: t.estadoLicencia === 'Activa' ? '#78350f' : '#065f46', color: t.estadoLicencia === 'Activa' ? '#fcd34d' : '#34d399', border: 'none', padding: '5px 8px', borderRadius: '6px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>{t.estadoLicencia === 'Activa' ? 'Pausar' : 'Activar'}</button>
                  <button type="button" onClick={() => toggleBloqueoDesarrolladorTenant(t.id)} style={{ backgroundColor: t.bloqueadoDesarrollador ? '#065f46' : '#7f1d1d', color: '#fff', border: 'none', padding: '5px 8px', borderRadius: '6px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>{t.bloqueadoDesarrollador ? 'Quitar bloqueo técnico' : 'Bloquear por mantenimiento'}</button>
                  {!supabaseConfigured && <button type="button" onClick={() => eliminarTenant(t.id, t.nombreBarberia)} style={{ backgroundColor: '#450a0a', color: '#f87171', border: '1px solid #ef4444', padding: '5px 8px', borderRadius: '6px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>Eliminar</button>}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginTop: '8px', color: '#cbd5e1', fontSize: '10px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                  <input
                    type="checkbox"
                    aria-label={`Mostrar manualmente la cuenta del desarrollador para ${t.nombreBarberia}`}
                    checked={t.app_settings?.developerAccountVisible === true}
                    disabled={developerVisibilitySavingId === t.id}
                    onChange={event => handleDeveloperAccountVisibility(t, event.target.checked)}
                  />
                  Mostrar manualmente los datos de cuenta del desarrollador
                </label>
                <span style={{ color: shouldShowDeveloperAccount(t, currentTime) ? '#86efac' : '#94a3b8' }}>
                  {hasManualDeveloperAccountVisibility(t)
                    ? t.app_settings?.developerAccountVisible === true
                      ? 'Visible por decisión del desarrollador'
                      : 'Oculta por decisión del desarrollador'
                    : shouldShowDeveloperAccount(t, currentTime)
                      ? 'Visible automáticamente: vencimiento en 2 días o menos'
                      : 'Oculta hasta activación manual o vencimiento próximo'}
                </span>
              </div>

              <LogoUploader
                nombre={t.nombreBarberia}
                logo={t.logo || ''}
                onChange={(logo) => handleLogoTenantDev(t, logo)}
              />

              <section style={{ borderTop: '1px solid #1e293b', paddingTop: '8px' }}>
                <h4 style={{ color: '#93c5fd', fontSize: '11px', margin: '0 0 4px' }}>Autogestión de silla e insumos · control exclusivo del desarrollador</h4>
                <p style={{ color: '#94a3b8', fontSize: '9px', margin: '0 0 7px' }}>El desarrollador administra este espacio; se sincroniza con Supabase y este navegador, y no altera pagos ni bloqueos de silla.</p>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                  <button type="button" onClick={() => updateSiteSelfManagementTimers(t.id, 'activate')} style={{ backgroundColor: '#1d4ed8', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: 'pointer', fontSize: '9px' }}>Activar 30 días para la sede</button>
                  <button type="button" onClick={() => updateSiteSelfManagementTimers(t.id, 'deactivate')} style={{ backgroundColor: '#475569', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: 'pointer', fontSize: '9px' }}>Desactivar espacio por sede</button>
                  <button type="button" onClick={() => updateSiteSelfManagementTimers(t.id, 'hide')} style={{ backgroundColor: '#475569', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: 'pointer', fontSize: '9px' }}>Ocultar / mostrar por sede</button>
                  <button type="button" onClick={() => updateSiteSelfManagementTimers(t.id, 'pause')} style={{ backgroundColor: '#92400e', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: 'pointer', fontSize: '9px' }}>Pausar / reanudar por sede</button>
                  <button type="button" onClick={() => updateSiteSelfManagementTimers(t.id, 'extend')} style={{ backgroundColor: '#065f46', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: 'pointer', fontSize: '9px' }}>Extender 30 días por sede</button>
                  <button type="button" onClick={() => updateSiteSelfManagementTimers(t.id, 'block')} style={{ backgroundColor: '#7f1d1d', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: 'pointer', fontSize: '9px' }}>Bloquear / habilitar espacio por sede</button>
                </div>
              </section>

              {supabaseConfigured && cuentaRestableciendoId === t.authUserId && (
                <form onSubmit={(e) => handleRestablecerClaveCuenta(e, t.authUserId)} style={{ display: 'flex', gap: '6px' }}>
                  <input type="password" autoComplete="new-password" placeholder="Nueva contraseña (mínimo 8 caracteres)" value={nuevaClaveCuenta} onChange={(e) => setNuevaClaveCuenta(e.target.value)} required minLength={8} style={{ flex: 1, backgroundColor: '#0f172a', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '10px' }} />
                  <button type="submit" style={{ backgroundColor: '#059669', color: '#fff', border: 'none', padding: '6px 10px', borderRadius: '4px', fontSize: '10px', fontWeight: 'bold' }}>Guardar</button>
                </form>
              )}

              {tenantEditandoId === t.id && (
                <form onSubmit={(e) => handleGuardarTenantDev(e, t.id)} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '8px', marginTop: '10px', borderTop: '1px solid #1e293b', paddingTop: '10px' }}>
                  <input type="text" placeholder="Nombre barbería" value={editTenantNombre} onChange={(e) => setEditTenantNombre(e.target.value)} style={{ backgroundColor: '#0f172a', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '10px' }} required />
                  {!supabaseConfigured && <>
                    <input type="text" placeholder="Propietario / Admin" value={editTenantDueno} onChange={(e) => setEditTenantDueno(e.target.value)} style={{ backgroundColor: '#0f172a', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '10px' }} required />
                    <input type="text" placeholder="Usuario admin" value={editTenantUser} onChange={(e) => setEditTenantUser(e.target.value)} style={{ backgroundColor: '#0f172a', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '10px' }} required />
                    <input type="password" placeholder="Nueva contraseña admin (opcional)" autoComplete="new-password" value={editTenantPass} onChange={(e) => setEditTenantPass(e.target.value)} style={{ backgroundColor: '#0f172a', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '10px' }} />
                    <input type="text" placeholder="WhatsApp" value={editTenantWp} onChange={(e) => setEditTenantWp(e.target.value)} style={{ backgroundColor: '#0f172a', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '10px' }} required />
                  </>}
                  {supabaseConfigured && <p style={{ gridColumn: '1 / -1', margin: 0, color: '#94a3b8', fontSize: '10px' }}>Las credenciales de acceso se gestionan de forma segura en Supabase.</p>}
                  {supabaseConfigured && <input type="text" aria-label="Nombre del perfil administrador" placeholder="Nombre del administrador" value={editTenantDueno} onChange={(e) => setEditTenantDueno(e.target.value)} style={{ backgroundColor: '#0f172a', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '10px' }} required maxLength={120} />}
                  {supabaseConfigured && <input type="email" aria-label="Correo de acceso del administrador" placeholder="Correo nuevo (vacío conserva el actual)" value={editTenantEmail} onChange={event => setEditTenantEmail(event.target.value)} style={{ backgroundColor: '#0f172a', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '10px' }} />}
                  <div style={{ display: 'flex', gap: '4px' }}>
                    <button type="submit" style={{ flex: 1, backgroundColor: '#059669', color: '#fff', border: 'none', padding: '6px', borderRadius: '4px', fontSize: '10px', fontWeight: 'bold', cursor: 'pointer' }}>Guardar</button>
                    <button type="button" onClick={() => setTenantEditandoId(null)} style={{ backgroundColor: '#334155', color: '#fff', border: 'none', padding: '6px', borderRadius: '4px', fontSize: '10px', cursor: 'pointer' }}>Cancelar</button>
                  </div>
                </form>
              )}

              {editMembershipTargetId === t.id && editMembershipTargetKind === 'tenant' && (
                <form onSubmit={event => guardarEdicionMembresia(event, t, 'tenant')} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px', marginTop: '10px', borderTop: '1px solid #7c3aed', paddingTop: '10px' }}>
                  <label style={{ color: '#cbd5e1', fontSize: '10px' }}>Plan SaaS<select aria-label={`Plan SaaS de ${t.nombreBarberia}`} value={editMembershipPlanId} onChange={event => applySaasPlanToMembershipEditor('tenant', event.target.value)} style={{ display: 'block', width: '100%', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px' }}><option value="">Plan personalizado</option>{saasPlans.filter(plan => plan.target_role === 'barbershop').map(plan => <option key={plan.id} value={plan.id}>{plan.name}</option>)}</select></label>
                  <label style={{ color: '#cbd5e1', fontSize: '10px' }}>Perfil de acceso<select aria-label={`Perfil de acceso de ${t.nombreBarberia}`} value={editMembershipProfile} onChange={event => applySaasProfileToMembershipEditor('tenant', event.target.value)} style={{ display: 'block', width: '100%', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px' }}><option value="premium">Premium</option><option value="basic">Básico</option><option value="personal">Personal</option></select></label>
                  <label style={{ color: '#cbd5e1', fontSize: '10px' }}>Barberos incluidos<input aria-label={`Cupo de ${t.nombreBarberia}`} type="number" min="1" value={editMembershipMaxBarbers} onChange={event => setEditMembershipMaxBarbers(event.target.value)} style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px' }} /></label>
                  <label style={{ color: '#cbd5e1', fontSize: '10px' }}>Precio acordado COP<input aria-label={`Precio de ${t.nombreBarberia}`} type="number" min="0" value={editMembershipPriceCop} onChange={event => setEditMembershipPriceCop(event.target.value)} style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px' }} /></label>
                  <label style={{ color: '#cbd5e1', fontSize: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}><input type="checkbox" checked={editMembershipShowPlanInfo} onChange={event => setEditMembershipShowPlanInfo(event.target.checked)} /> Mostrar botón / opción de planes y membresía</label>
                  <SaasFeatureColumns
                    role="barbershop"
                    modules={editMembershipFeatureModules}
                    labelSuffix={`de ${t.nombreBarberia}`}
                    onChange={(modules, key) => {
                      setEditMembershipFeatureModules(modules);
                      if (key === 'quickTurn') {
                        setEditMembershipQuickTurnEnabled(getSaasModuleState(modules, 'quickTurn') === 'active');
                      }
                    }}
                  />
                  <label style={{ color: '#cbd5e1', fontSize: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <input
                      type="checkbox"
                      aria-label={`Cobro sin cita habilitado operativamente de ${t.nombreBarberia}`}
                      checked={editMembershipQuickTurnEnabled}
                      onChange={event => setEditMembershipQuickTurnEnabled(event.target.checked)}
                    />
                    Habilitar cobros sin cita en la sede
                  </label>
                  <button type="submit" style={{ backgroundColor: '#059669', color: '#fff', border: 0, borderRadius: '5px', padding: '7px', fontWeight: 'bold' }}>Guardar membresía</button>
                  <button type="button" onClick={() => setEditMembershipTargetId(null)} style={{ backgroundColor: '#334155', color: '#fff', border: 0, borderRadius: '5px', padding: '7px' }}>Cancelar</button>
                </form>
              )}
            </div>
          ))}
        </div>
      </div>

      <div style={{ backgroundColor: '#0f172a', border: '1px solid #3b82f6', padding: '16px', borderRadius: '12px' }}>
        <h3 style={{ margin: '0 0 10px 0', color: '#60a5fa', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <Edit3 style={{ width: '16px', height: '16px' }} /> Administrar Perfiles Independientes / Solistas
        </h3>
        
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '16px' }}>
          {perfilesIndependientes.map(pi => (
            <div key={pi.id} style={{ backgroundColor: '#020617', padding: '12px', borderRadius: '8px', border: '1px solid #334155' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                <div>
                  <span style={{ fontSize: '13px', color: '#fff', fontWeight: 'bold' }}>⭐ {pi.nombreBarberia} ({pi.propietario})</span>
                  <p style={{ fontSize: '10px', color: '#a5b4fc', margin: '2px 0 0 0' }}>Código para clientes: <strong>{pi.codigoPublico || pi.id}</strong></p>
                  <DirectBookingLinkButton codigo={pi.codigoPublico || pi.id} />
                  <p style={{ fontSize: '10px', color: '#fbbf24', margin: '2px 0 0 0' }}>
                    {supabaseConfigured ? 'Acceso administrado por Supabase.' : <>Usuario: <strong>{pi.username}</strong> · La contraseña no se muestra.</>} · Suscripción: {etiquetaSuscripcion(pi, currentTime)}{pi.bloqueadoDesarrollador ? ' · Bloqueo de mantenimiento activo' : ''} · {inactivoPorDias(pi, currentTime) ? 'Sin actividad ≥30 días' : 'Actividad reciente'}
                  </p>
                  {supabaseConfigured && <p style={{ fontSize: '10px', color: '#94a3b8', margin: '2px 0 0 0' }}>Correo de acceso: {accountEmailsByUserId[pi.authUserId] || pi.email || 'No disponible'}</p>}
                </div>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  <button type="button" onClick={() => handleBloquearIndependiente(pi)} disabled={manualAccountLockBusyKey === `booking_entity:${pi.id}`} style={{ backgroundColor: pi.accessBlocked || pi.accessDisabled ? '#065f46' : '#7f1d1d', color: '#fff', border: 'none', padding: '5px 8px', borderRadius: '6px', cursor: manualAccountLockBusyKey === `booking_entity:${pi.id}` ? 'wait' : 'pointer', fontSize: '10px', fontWeight: 'bold' }}>
                    {manualAccountLockBusyKey === `booking_entity:${pi.id}` ? 'Guardando…' : pi.accessBlocked || pi.accessDisabled ? 'Desbloquear cuenta' : 'Bloquear cuenta'}
                  </button>
                  <button type="button" onClick={() => accederIndependienteTiempoReal(pi)} style={{ backgroundColor: '#3b82f6', color: '#fff', border: 'none', padding: '5px 8px', borderRadius: '6px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>Ver</button>
                  <button type="button" onClick={() => iniciarEdicionIndependiente(pi)} style={{ backgroundColor: '#f59e0b', color: '#020617', border: 'none', padding: '5px 8px', borderRadius: '6px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>{supabaseConfigured ? 'Editar nombre' : 'Editar Claves'}</button>
                  <button type="button" onClick={() => iniciarEdicionMembresia(pi, 'independent')} style={{ backgroundColor: '#7c3aed', color: '#fff', border: 'none', padding: '5px 8px', borderRadius: '6px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>Plan / interfaz</button>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '4px', color: '#fbbf24', fontSize: '9px', padding: '0 4px' }}>
                    <input type="checkbox" checked={Boolean(pi.showChairRent)} onChange={event => handleSetIndependentChairRent(pi, event.target.checked)} />
                    Habilitar pago de silla / puesto
                  </label>
                  {previousMembershipConfigs[`independent:${pi.id}`] && <button type="button" onClick={() => handleEmergencyMembershipRevert(pi, 'independent')} style={{ backgroundColor: '#991b1b', color: '#fff', border: '1px solid #f87171', padding: '5px 8px', borderRadius: '6px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>Reversión de Emergencia</button>}
                  {supabaseConfigured && pi.authUserId && <button type="button" onClick={() => { setCuentaRestableciendoId(pi.authUserId); setNuevaClaveCuenta(''); }} style={{ backgroundColor: '#3b82f6', color: '#fff', border: 'none', padding: '5px 8px', borderRadius: '6px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>Restablecer clave</button>}
                  <button type="button" onClick={() => togglePausarIndependiente(pi.id)} style={{ backgroundColor: pi.estadoLicencia === 'Activa' ? '#78350f' : '#065f46', color: pi.estadoLicencia === 'Activa' ? '#fcd34d' : '#34d399', border: 'none', padding: '5px 8px', borderRadius: '6px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>
                    {pi.estadoLicencia === 'Activa' ? 'Pausar' : 'Activar'}
                  </button>
                  <button type="button" onClick={() => toggleBloqueoDesarrolladorIndependiente(pi.id)} style={{ backgroundColor: pi.bloqueadoDesarrollador ? '#065f46' : '#7f1d1d', color: '#fff', border: 'none', padding: '5px 8px', borderRadius: '6px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>
                    {pi.bloqueadoDesarrollador ? 'Quitar bloqueo técnico' : 'Bloquear por mantenimiento'}
                  </button>
                  {!supabaseConfigured && <button type="button" onClick={() => eliminarPerfilIndependiente(pi.id, pi.nombreBarberia)} style={{ backgroundColor: '#450a0a', color: '#f87171', border: '1px solid #ef4444', padding: '5px 8px', borderRadius: '6px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>Eliminar</button>}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginTop: '8px', color: '#cbd5e1', fontSize: '10px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                  <input
                    type="checkbox"
                    aria-label={`Mostrar manualmente la cuenta del desarrollador para ${pi.nombreBarberia}`}
                    checked={pi.app_settings?.developerAccountVisible === true}
                    disabled={developerVisibilitySavingId === pi.id}
                    onChange={event => handleDeveloperAccountVisibility(pi, event.target.checked)}
                  />
                  Mostrar manualmente los datos de cuenta del desarrollador
                </label>
                <span style={{ color: shouldShowDeveloperAccount(pi, currentTime) ? '#86efac' : '#94a3b8' }}>
                  {hasManualDeveloperAccountVisibility(pi)
                    ? pi.app_settings?.developerAccountVisible === true
                      ? 'Visible por decisión del desarrollador'
                      : 'Oculta por decisión del desarrollador'
                    : shouldShowDeveloperAccount(pi, currentTime)
                      ? 'Visible automáticamente: vencimiento en 2 días o menos'
                      : 'Oculta hasta activación manual o vencimiento próximo'}
                </span>
              </div>

              <section style={{ borderTop: '1px solid #1e293b', paddingTop: '8px' }}>
                <h4 style={{ color: '#93c5fd', fontSize: '11px', margin: '0 0 4px' }}>Espacio de insumos · control exclusivo del desarrollador</h4>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#cbd5e1', fontSize: '10px', margin: '6px 0' }}>
                  <input
                    type="checkbox"
                    aria-label={`Espacio de insumos de ${pi.nombreBarberia}`}
                    checked={pi.independentSuppliesEnabled === true}
                    onChange={event => handleSetIndependentSupplies(pi, event.target.checked)}
                  />
                  Mostrar espacio de autogestión / insumos (demo)
                </label>
                <p style={{ color: '#94a3b8', fontSize: '9px', margin: '0 0 7px' }}>
                  Estado: {getSelfManagementState(pi).enabled
                    ? getSelfManagementState(pi).blocked ? 'bloqueado' : getSelfManagementState(pi).hidden ? 'oculto' : 'activo'
                    : 'desactivado'}
                  {getSelfManagementState(pi).expiresAt ? ` · vence ${new Date(getSelfManagementState(pi).expiresAt).toLocaleString('es-CO')}` : ''}
                </p>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                  <button type="button" onClick={() => updateSelfManagementTimer(pi, 'activate')} style={{ backgroundColor: '#1d4ed8', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: 'pointer', fontSize: '9px' }}>Activar / renovar 30 días</button>
                  <button type="button" onClick={() => updateSelfManagementTimer(pi, 'deactivate')} disabled={!getSelfManagementState(pi).enabled} style={{ backgroundColor: '#475569', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: getSelfManagementState(pi).enabled ? 'pointer' : 'not-allowed', fontSize: '9px' }}>Desactivar espacio</button>
                  <button type="button" onClick={() => updateSelfManagementTimer(pi, 'hide')} style={{ backgroundColor: '#475569', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: 'pointer', fontSize: '9px' }}>{getSelfManagementState(pi).hidden ? 'Mostrar espacio' : 'Ocultar espacio'}</button>
                  <button type="button" onClick={() => updateSelfManagementTimer(pi, 'pause')} style={{ backgroundColor: '#92400e', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: 'pointer', fontSize: '9px' }}>{getSelfManagementState(pi).paused ? 'Reanudar temporizador' : 'Pausar temporizador'}</button>
                  <button type="button" onClick={() => updateSelfManagementTimer(pi, 'extend')} style={{ backgroundColor: '#065f46', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: 'pointer', fontSize: '9px' }}>Extender 30 días</button>
                  <button type="button" onClick={() => updateSelfManagementTimer(pi, 'block')} style={{ backgroundColor: '#7f1d1d', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: 'pointer', fontSize: '9px' }}>{getSelfManagementState(pi).blocked ? 'Habilitar espacio' : 'Bloquear espacio'}</button>
                </div>
              </section>

              <LogoUploader
                nombre={pi.nombreBarberia}
                logo={pi.logo || ''}
                onChange={(logo) => handleLogoIndependienteDev(pi, logo)}
              />

              {supabaseConfigured && cuentaRestableciendoId === pi.authUserId && (
                <form onSubmit={(e) => handleRestablecerClaveCuenta(e, pi.authUserId)} style={{ display: 'flex', gap: '6px' }}>
                  <input type="password" autoComplete="new-password" placeholder="Nueva contraseña (mínimo 8 caracteres)" value={nuevaClaveCuenta} onChange={(e) => setNuevaClaveCuenta(e.target.value)} required minLength={8} style={{ flex: 1, backgroundColor: '#0f172a', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '10px' }} />
                  <button type="submit" style={{ backgroundColor: '#059669', color: '#fff', border: 'none', padding: '6px 10px', borderRadius: '4px', fontSize: '10px', fontWeight: 'bold' }}>Guardar</button>
                </form>
              )}

              {perfilIndepEditandoId === pi.id && (
                <form onSubmit={(e) => handleGuardarIndependienteDev(e, pi.id)} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '8px', marginTop: '10px', borderTop: '1px solid #1e293b', paddingTop: '10px' }}>
                  <input type="text" placeholder="Nombre barbería" value={editIndepNombre} onChange={(e) => setEditIndepNombre(e.target.value)} style={{ backgroundColor: '#0f172a', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '10px' }} required />
                  {!supabaseConfigured && <>
                    <input type="text" placeholder="Propietario" value={editIndepPropietario} onChange={(e) => setEditIndepPropietario(e.target.value)} style={{ backgroundColor: '#0f172a', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '10px' }} required />
                    <input type="text" placeholder="Usuario" value={editIndepUser} onChange={(e) => setEditIndepUser(e.target.value)} style={{ backgroundColor: '#0f172a', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '10px' }} required />
                    <input type="password" placeholder="Nueva contraseña (opcional)" autoComplete="new-password" value={editIndepClave} onChange={(e) => setEditIndepClave(e.target.value)} style={{ backgroundColor: '#0f172a', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '10px' }} />
                  </>}
                  {supabaseConfigured && <p style={{ gridColumn: '1 / -1', margin: 0, color: '#94a3b8', fontSize: '10px' }}>Las credenciales de acceso se gestionan de forma segura en Supabase.</p>}
                  {supabaseConfigured && <input type="text" aria-label="Nombre del perfil independiente" placeholder="Nombre del propietario" value={editIndepPropietario} onChange={(e) => setEditIndepPropietario(e.target.value)} style={{ backgroundColor: '#0f172a', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '10px' }} required maxLength={120} />}
                  {supabaseConfigured && <input type="email" aria-label="Correo de acceso independiente" placeholder="Correo nuevo (vacío conserva el actual)" value={editIndepEmail} onChange={event => setEditIndepEmail(event.target.value)} style={{ backgroundColor: '#0f172a', color: '#fff', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '10px' }} />}
                  <div style={{ display: 'flex', gap: '4px' }}>
                    <button type="submit" style={{ flex: 1, backgroundColor: '#059669', color: '#fff', border: 'none', padding: '6px', borderRadius: '4px', fontSize: '10px', fontWeight: 'bold', cursor: 'pointer' }}>Guardar</button>
                    <button type="button" onClick={() => setPerfilIndepEditandoId(null)} style={{ backgroundColor: '#334155', color: '#fff', border: 'none', padding: '6px', borderRadius: '4px', fontSize: '10px', cursor: 'pointer' }}>Cancelar</button>
                  </div>
                </form>
              )}

              {editMembershipTargetId === pi.id && editMembershipTargetKind === 'independent' && (
                <form onSubmit={event => guardarEdicionMembresia(event, pi, 'independent')} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px', marginTop: '10px', borderTop: '1px solid #7c3aed', paddingTop: '10px' }}>
                  <label style={{ color: '#cbd5e1', fontSize: '10px' }}>Plan SaaS<select aria-label={`Plan SaaS de ${pi.nombreBarberia}`} value={editMembershipPlanId} onChange={event => applySaasPlanToMembershipEditor('independent', event.target.value)} style={{ display: 'block', width: '100%', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px' }}><option value="">Plan personalizado</option>{saasPlans.filter(plan => plan.target_role === 'independent').map(plan => <option key={plan.id} value={plan.id}>{plan.name}</option>)}</select></label>
                  <label style={{ color: '#cbd5e1', fontSize: '10px' }}>Perfil de acceso<select aria-label={`Perfil de acceso de ${pi.nombreBarberia}`} value={editMembershipProfile} onChange={event => applySaasProfileToMembershipEditor('independent', event.target.value)} style={{ display: 'block', width: '100%', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px' }}><option value="premium">Premium</option><option value="basic">Básico</option><option value="personal">Personal</option></select></label>
                  <label style={{ color: '#cbd5e1', fontSize: '10px' }}>Barberos incluidos<input aria-label={`Cupo de ${pi.nombreBarberia}`} type="number" min="1" value={editMembershipMaxBarbers} onChange={event => setEditMembershipMaxBarbers(event.target.value)} style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px' }} /></label>
                  <label style={{ color: '#cbd5e1', fontSize: '10px' }}>Precio acordado COP<input aria-label={`Precio de ${pi.nombreBarberia}`} type="number" min="0" value={editMembershipPriceCop} onChange={event => setEditMembershipPriceCop(event.target.value)} style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '7px', borderRadius: '5px' }} /></label>
                  <label style={{ color: '#cbd5e1', fontSize: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}><input type="checkbox" checked={editMembershipShowPlanInfo} onChange={event => setEditMembershipShowPlanInfo(event.target.checked)} /> Mostrar botón / opción de planes y membresía</label>
                  <SaasFeatureColumns
                    role="independent"
                    modules={editMembershipFeatureModules}
                    labelSuffix={`de ${pi.nombreBarberia}`}
                    onChange={(modules, key) => {
                      setEditMembershipFeatureModules(modules);
                      if (key === 'quickTurn') {
                        setEditMembershipQuickTurnEnabled(getSaasModuleState(modules, 'quickTurn') === 'active');
                      }
                    }}
                  />
                  <label style={{ color: '#cbd5e1', fontSize: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <input
                      type="checkbox"
                      aria-label={`Cobro sin cita habilitado operativamente de ${pi.nombreBarberia}`}
                      checked={editMembershipQuickTurnEnabled}
                      onChange={event => setEditMembershipQuickTurnEnabled(event.target.checked)}
                    />
                    Habilitar cobros sin cita en el perfil
                  </label>
                  <label style={{ color: '#cbd5e1', fontSize: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}><input aria-label={`Espacio de insumos de ${pi.nombreBarberia}`} type="checkbox" checked={editMembershipIndependentSuppliesEnabled} onChange={event => setEditMembershipIndependentSuppliesEnabled(event.target.checked)} /> Habilitar espacio de autogestión / insumos (demo)</label>
                  <button type="submit" style={{ backgroundColor: '#059669', color: '#fff', border: 0, borderRadius: '5px', padding: '7px', fontWeight: 'bold' }}>Guardar membresía</button>
                  <button type="button" onClick={() => setEditMembershipTargetId(null)} style={{ backgroundColor: '#334155', color: '#fff', border: 0, borderRadius: '5px', padding: '7px' }}>Cancelar</button>
                </form>
              )}
            </div>
          ))}
        </div>

        <h4 style={{ margin: '0 0 8px 0', color: '#fbbf24', fontSize: '12px' }}>Crear Nuevo Perfil Independiente / Solista</h4>
        <form onSubmit={handleCrearPerfilIndependienteNuevo} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px' }}>
          <input type="text" placeholder="Nombre de barbería (opcional)" value={nuevoIndepNombre} onChange={(e) => setNuevoIndepNombre(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          <input type="text" placeholder="Nombre propietario (opcional)" value={nuevoIndepPropietario} onChange={(e) => setNuevoIndepPropietario(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />
          {!supabaseConfigured && <input type="text" placeholder="Usuario login (opcional)" value={nuevoIndepUser} onChange={(e) => setNuevoIndepUser(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} />}
          <input type="email" aria-label="Correo de acceso independiente" placeholder="Correo de acceso (Supabase)" value={nuevoEmailIndep} onChange={(e) => setNuevoEmailIndep(e.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} required />
          <input type="password" placeholder="Contraseña" value={nuevoIndepPass} onChange={(e) => setNuevoIndepPass(e.target.value)} autoComplete="new-password" minLength={8} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }} required />
          <SubscriptionPlanSelector value={newIndependentPlan} onChange={setNewIndependentPlan} label="Plan inicial del independiente" />
          <select aria-label="Plan SaaS para independiente" value={newIndependentSaasPlanId} onChange={event => applySaasPlanToForm('independent', event.target.value)} style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px', fontSize: '11px' }}>
            <option value="">Plan personalizado</option>
            {saasPlans.filter(plan => plan.target_role === 'independent').map(plan => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
          </select>
          <label style={{ color: '#cbd5e1', fontSize: '11px' }}>Barberos incluidos<input aria-label="Barberos incluidos independiente" type="number" min="1" value={newIndependentMaxBarbers} onChange={event => setNewIndependentMaxBarbers(event.target.value)} style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px' }} /></label>
          <label style={{ color: '#cbd5e1', fontSize: '11px' }}>Precio acordado COP<input aria-label="Precio independiente COP" type="number" min="0" value={newIndependentPriceCop} onChange={event => setNewIndependentPriceCop(event.target.value)} style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #334155', padding: '8px', borderRadius: '6px' }} /></label>
          <label style={{ color: '#cbd5e1', fontSize: '11px', display: 'flex', alignItems: 'center', gap: '6px' }}><input type="checkbox" checked={newIndependentShowPlanInfo} onChange={event => setNewIndependentShowPlanInfo(event.target.checked)} /> Mostrar botón / opción de planes y membresía</label>
          <label style={{ color: '#cbd5e1', fontSize: '11px', display: 'flex', alignItems: 'center', gap: '6px' }}><input type="checkbox" checked={newIndependentShowChairRent} onChange={event => setNewIndependentShowChairRent(event.target.checked)} /> Habilitar pago de silla / puesto</label>
          <label style={{ color: '#cbd5e1', fontSize: '11px', display: 'flex', alignItems: 'center', gap: '6px' }}><input type="checkbox" checked={newIndependentSuppliesEnabled} onChange={event => setNewIndependentSuppliesEnabled(event.target.checked)} /> Habilitar autogestión / insumos (demo)</label>
          <SaasFeatureColumns role="independent" modules={newIndependentFeatureModules} labelSuffix="para perfil independiente nuevo" onChange={setNewIndependentFeatureModules} />
          <button type="submit" style={{ backgroundColor: '#3b82f6', color: '#fff', fontWeight: 'bold', padding: '8px', borderRadius: '6px', border: 'none', cursor: 'pointer', fontSize: '11px', gridColumn: '1 / -1' }}>Crear Perfil Independiente Nuevo</button>
        </form>
      </div>

      <div style={{ backgroundColor: '#0f172a', border: '1px solid rgba(245, 158, 11, 0.3)', padding: '14px', borderRadius: '10px' }}>
        <h3 style={{ margin: '0 0 10px 0', color: '#fbbf24', fontSize: '13px' }}>{supabaseConfigured ? 'Cuentas de barberos y control de acceso' : 'Control Desarrollador: Cuentas de Barberos de la Sede'}</h3>
        <p style={{ color: '#94a3b8', fontSize: '9px', margin: '0 0 10px' }}>Solo el desarrollador puede activar, desactivar, ocultar o bloquear el espacio. Los ajustes se guardan en Supabase y en este navegador, separados del estado operativo de silla y del bloqueo por pago.</p>
        {selfManagementControlsError && <p role="alert" style={{ color: '#fca5a5', fontSize: '10px' }}>{selfManagementControlsError}</p>}
        {independentWarningControlsError && <p role="alert" style={{ color: '#fca5a5', fontSize: '10px' }}>{independentWarningControlsError}</p>}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '10px' }}>
          {barberos.map(b => (
            <div key={b.id} style={{ backgroundColor: '#020617', padding: '12px', borderRadius: '8px', border: '1px solid #334155', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <span style={{ fontSize: '12px', color: '#fff', fontWeight: 'bold' }}>{b.nombre}</span>
                  <p style={{ fontSize: '10px', color: '#fbbf24', margin: '2px 0 0 0' }}>
                    Usuario: <strong>{b.username}</strong> · La contraseña no se muestra.
                  </p>
                  {supabaseConfigured && <p style={{ fontSize: '10px', color: '#94a3b8', margin: '2px 0 0 0' }}>Correo de acceso: {accountEmailsByUserId[b.authUserId] || b.email || 'No disponible'}</p>}
                  {b.outOfHoursPaused && <p style={{ margin: '4px 0 0', color: '#fbbf24', fontSize: '10px' }}>Pausa exclusiva de horario activa.</p>}
                </div>
                {supabaseConfigured && b.authUserId && <button type="button" onClick={() => { setCuentaRestableciendoId(b.authUserId); setNuevaClaveCuenta(''); }} style={{ backgroundColor: '#3b82f6', color: '#fff', border: 'none', padding: '4px 8px', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>Restablecer clave</button>}
                {supabaseConfigured && b.authUserId && <button type="button" onClick={() => handleCambiarAccesoCuenta(b.authUserId, b.accessDisabled ? 'activate' : 'revoke')} style={{ backgroundColor: b.accessDisabled ? '#065f46' : '#7f1d1d', color: '#fff', border: 'none', padding: '4px 8px', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>{b.accessDisabled ? 'Habilitar acceso' : 'Anular acceso'}</button>}
                {supabaseConfigured && b.authUserId && <button type="button" onClick={() => { setBarberoEditandoNombre(barberoEditandoNombre === b.id ? null : b.id); setNuevoNombreBarberoDev(b.nombre || ''); }} style={{ backgroundColor: '#f59e0b', color: '#020617', border: 'none', padding: '4px 8px', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>{barberoEditandoNombre === b.id ? 'Cancelar nombre' : 'Editar nombre'}</button>}
                {!supabaseConfigured && <button type="button" onClick={() => setBarberoEditandoClave(barberoEditandoClave === b.id ? null : b.id)} style={{ backgroundColor: '#3b82f6', color: '#fff', border: 'none', padding: '4px 8px', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>
                  {barberoEditandoClave === b.id ? 'Cancelar' : 'Modificar Clave'}
                </button>}
              </div>
              {supabaseConfigured && barberoEditandoNombre === b.id && (
                <form onSubmit={event => handleGuardarNombreBarberoDev(event, b)} style={{ display: 'flex', gap: '6px', marginTop: '4px' }}>
                  <input type="text" aria-label={`Nuevo nombre del perfil ${b.nombre}`} value={nuevoNombreBarberoDev} onChange={event => setNuevoNombreBarberoDev(event.target.value)} required maxLength={120} style={{ flex: 1, backgroundColor: '#0f172a', color: '#fff', border: '1px solid #334155', padding: '4px', borderRadius: '4px', fontSize: '10px' }} />
                  <input type="email" aria-label={`Nuevo correo de acceso ${b.nombre}`} placeholder="Correo nuevo (opcional)" value={nuevoCorreoBarberoDev} onChange={event => setNuevoCorreoBarberoDev(event.target.value)} style={{ flex: 1, backgroundColor: '#0f172a', color: '#fff', border: '1px solid #334155', padding: '4px', borderRadius: '4px', fontSize: '10px' }} />
                  <button type="submit" style={{ backgroundColor: '#059669', color: '#fff', border: 'none', padding: '4px 8px', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>Guardar nombre</button>
                </form>
              )}
              {b.outOfHoursPaused && <button type="button" onClick={() => handleEmergencyOutOfHoursRevert(b)} style={{ backgroundColor: '#991b1b', color: '#fff', border: '1px solid #f87171', padding: '6px 8px', borderRadius: '5px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>Reversión extrema: quitar pausa de horario</button>}
              <div style={{ borderTop: '1px solid #1e293b', paddingTop: '7px', display: 'grid', gap: '6px' }}>
                <span style={{ color: '#93c5fd', fontSize: '10px' }}>
                  Autogestión: {getSelfManagementState(b).enabled ? (getSelfManagementState(b).blocked ? 'bloqueada' : getSelfManagementState(b).paused ? 'pausada' : getSelfManagementState(b).hidden ? 'oculta' : 'activa') : 'inactiva'}
                  {getSelfManagementState(b).expiresAt ? ` · vence ${new Date(getSelfManagementState(b).expiresAt).toLocaleString('es-CO')}` : ''}
                </span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                  <button type="button" onClick={() => updateSelfManagementTimer(b, 'activate')} style={{ backgroundColor: '#1d4ed8', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: 'pointer', fontSize: '9px' }}>Activar 30 días</button>
                  <button type="button" onClick={() => updateSelfManagementTimer(b, 'deactivate')} disabled={!getSelfManagementState(b).enabled} style={{ backgroundColor: '#475569', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: getSelfManagementState(b).enabled ? 'pointer' : 'not-allowed', fontSize: '9px' }}>Desactivar espacio</button>
                  <button type="button" onClick={() => updateSelfManagementTimer(b, 'hide')} style={{ backgroundColor: '#475569', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: 'pointer', fontSize: '9px' }}>{getSelfManagementState(b).hidden ? 'Mostrar espacio' : 'Ocultar espacio'}</button>
                  <button type="button" onClick={() => updateSelfManagementTimer(b, 'pause')} style={{ backgroundColor: '#92400e', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: 'pointer', fontSize: '9px' }}>{getSelfManagementState(b).paused ? 'Reanudar temporizador' : 'Pausar temporizador'}</button>
                  <button type="button" onClick={() => updateSelfManagementTimer(b, 'extend')} style={{ backgroundColor: '#065f46', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: 'pointer', fontSize: '9px' }}>Extender 30 días</button>
                  <button type="button" onClick={() => updateSelfManagementTimer(b, 'block')} style={{ backgroundColor: '#7f1d1d', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: 'pointer', fontSize: '9px' }}>{getSelfManagementState(b).blocked ? 'Habilitar espacio' : 'Bloquear espacio'}</button>
                </div>
                <span style={{ color: '#fbbf24', fontSize: '10px' }}>
                  Aviso independiente: {b.independentWarningUntil ? new Date(b.independentWarningUntil).toLocaleString('es-CO') : 'sin aviso activo'}
                </span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                  <button type="button" onClick={() => handleSetIndependentWarning(b, new Date((Number(currentTime) || Date.now()) + DAY_MS).toISOString())} style={{ backgroundColor: '#b45309', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: 'pointer', fontSize: '9px' }}>Activar aviso independiente (24h)</button>
                  <button type="button" onClick={() => handleSetIndependentWarning(b, null)} disabled={!b.independentWarningUntil} style={{ backgroundColor: '#475569', color: '#fff', border: 0, borderRadius: '4px', padding: '5px 7px', cursor: 'pointer', fontSize: '9px' }}>Quitar aviso</button>
                  {b.independentWarningUntil && <button type="button" onClick={() => handleEmergencyIndependentWarningRevert(b)} style={{ backgroundColor: '#991b1b', color: '#fff', border: '1px solid #f87171', borderRadius: '4px', padding: '5px 7px', cursor: 'pointer', fontSize: '9px' }}>Reversión extrema del aviso</button>}
                </div>
              </div>

              {supabaseConfigured && cuentaRestableciendoId === b.authUserId && (
                <form onSubmit={(e) => handleRestablecerClaveCuenta(e, b.authUserId)} style={{ display: 'flex', gap: '6px', marginTop: '4px' }}>
                  <input type="password" autoComplete="new-password" placeholder="Nueva contraseña (mínimo 8 caracteres)" value={nuevaClaveCuenta} onChange={(e) => setNuevaClaveCuenta(e.target.value)} required minLength={8} style={{ flex: 1, backgroundColor: '#0f172a', color: '#fff', border: '1px solid #334155', padding: '4px', borderRadius: '4px', fontSize: '10px' }} />
                  <button type="submit" style={{ backgroundColor: '#059669', color: '#fff', border: 'none', padding: '4px 8px', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>Guardar</button>
                </form>
              )}

              {!supabaseConfigured && barberoEditandoClave === b.id && (
                <form onSubmit={(e) => handleModificarClaveBarberoDev(e, b.id)} style={{ display: 'flex', gap: '6px', marginTop: '4px' }}>
                  <input type="text" placeholder="Nueva contraseña..." value={nuevaClaveBarberoDev} onChange={(e) => setNuevaClaveBarberoDev(e.target.value)} style={{ flex: 1, backgroundColor: '#0f172a', color: '#fff', border: '1px solid #334155', padding: '4px', borderRadius: '4px', fontSize: '10px' }} required />
                  <button type="submit" style={{ backgroundColor: '#059669', color: '#fff', border: 'none', padding: '4px 8px', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', fontWeight: 'bold' }}>Guardar</button>
                </form>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}