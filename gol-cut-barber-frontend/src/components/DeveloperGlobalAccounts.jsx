import React, { useMemo, useState } from 'react';
import SubscriptionPlanSelector, { defaultSubscriptionPlan } from './SubscriptionPlanSelector';
import AccountInspectionPanel from './AccountInspectionPanel';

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
const getModuleState = (modules, key) => {
  const value = modules && typeof modules === 'object' ? modules[key] : undefined;
  if (value === true || value === 1 || value === 'true' || value === 'activo') return 'active';
  if (value === false || value === 0 || value === 'false' || value === 'oculto') return 'hidden';
  if (value === 'candado') return 'locked';
  return ['active', 'locked', 'hidden'].includes(value) ? value : 'hidden';
};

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
const accountRoleLabels = {
  independent: 'Independiente',
  admin: 'Admin de barbería',
  barber: 'Barbero',
  developer: 'Desarrollador'
};

const describeError = (error) => {
  const message = typeof error === 'string' ? error : error?.message;
  const details = error?.details;
  const hint = error?.hint;
  const code = error?.code;
  return [
    message,
    details && `Detalle: ${details}`,
    hint && `Sugerencia: ${hint}`,
    code && `Código: ${code}`
  ].filter(Boolean).join('\n') || 'No se recibió detalle del error.';
};

export default function DeveloperGlobalAccounts({
  tenants,
  barbers,
  independentProfiles,
  appointments,
  currentTime,
  canDelete,
  onRenewSubscription,
  onToggleStatus,
  onToggleSelfManagementAccess,
  onToggleManualLock,
  onToggleAutoExpirationExempt,
  onHardDelete,
  onViewTenant,
  onViewIndependent,
  onViewBarber,
  productionShieldEnabled,
  onToggleProductionShield,
  shieldSaving,
  shieldError,
  saasPlans = [],
  saasModuleOptions = [],
  getPlanComponents,
  getAccountModules
}) {
  const [filter, setFilter] = useState('');
  const [filterType, setFilterType] = useState('all');
  const [filterStatus, setFilterStatus] = useState('all');
  const [busyKey, setBusyKey] = useState('');
  const [selectedPlans, setSelectedPlans] = useState({});
  const [selectedSaasPlans, setSelectedSaasPlans] = useState({});
  const [membershipOverrides, setMembershipOverrides] = useState({});
  const [selectedAccount, setSelectedAccount] = useState(null);
  const [annualIncreasePercent, setAnnualIncreasePercent] = useState('0');
  const [supplyPeriod, setSupplyPeriod] = useState('month');
  const [supplySelectedDay, setSupplySelectedDay] = useState(() => localDateKey(new Date(currentTime)));
  const [supplySelectedMonth, setSupplySelectedMonth] = useState(() => monthKeyFor(currentTime));
  const [supplyItemPriceOverrides, setSupplyItemPriceOverrides] = useState({});
  const [supplyIntelligenceExpanded, setSupplyIntelligenceExpanded] = useState(false);
  const [supplyBreakdownExpanded, setSupplyBreakdownExpanded] = useState(false);
  const [supplyMonth, setSupplyMonth] = useState(() => monthKeyFor(currentTime));
  const [wholesaleUnitCost, setWholesaleUnitCost] = useState('');
  const [suggestedSalePrice, setSuggestedSalePrice] = useState('');
  const getSelectedPlanComponents = account => {
    const selectedPlanId = Object.prototype.hasOwnProperty.call(selectedSaasPlans, account.key)
      ? selectedSaasPlans[account.key]
      : account.source.saasPlanId || '';
    const selectedPlan = saasPlans.find(item => String(item.id) === String(selectedPlanId));
    return selectedPlan && getPlanComponents
      ? getPlanComponents(selectedPlan, account.kind === 'tenant' ? 'barbershop' : 'independent')
      : null;
  };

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
  const seenAccountKeys = new Set();
  const uniqueAccounts = accounts.filter(account => {
    const uniqueKey = account.id
      || account.source?.tenant_id
      || account.tenantId
      || account.userId
      || account.source?.user_id;
    if (uniqueKey) {
      const normalizedKey = String(uniqueKey);
      if (seenAccountKeys.has(normalizedKey)) return false;
      seenAccountKeys.add(normalizedKey);
    }

    return true;
  });
  const visibleAccounts = uniqueAccounts.filter(account => {
    const source = account.source || {};
    const searchableValues = [
      account.name,
      account.role,
      account.location,
      account.id,
      source.username,
      source.email,
      source.emailAddress,
      source.correo,
      source.dueno,
      source.owner,
      source.responsable,
      source.propietario
    ];
    const matchesText = !normalizedFilter || searchableValues.some(value => (
      String(value || '').toLocaleLowerCase('es').includes(normalizedFilter)
    ));
    const matchesType = filterType === 'all' || account.kind === filterType;
    const matchesStatus = filterStatus === 'all'
      || (filterStatus === 'active' ? account.active : !account.active);
    return matchesText && matchesType && matchesStatus;
  });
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
  const supplyIntelligence = useMemo(() => {
    const barberUserIds = new Set(accounts
      .filter(account => account.kind === 'barber')
      .map(account => account.userId)
      .filter(Boolean));
    const accountGroups = new Map();
    const networkItems = new Map();
    let totalSpent = 0;
    let totalQuantity = 0;

    accounts.forEach(account => {
      if (account.kind === 'tenant' && account.userId && barberUserIds.has(account.userId)) return;
      const role = account.kind === 'barber'
        ? account.source?.esBarberoAdministrador ? 'Administrador · Barbero de sede' : 'Barbero de sede'
        : account.kind === 'independent' ? 'Barbero independiente' : 'Administrador de sede';
      const group = {
        key: account.key,
        name: account.name,
        role,
        location: account.location,
        totalSpent: 0,
        totalQuantity: 0,
        items: new Map()
      };
      const supplies = Array.isArray(account.source?.barberSupplies)
        ? account.source.barberSupplies
        : Array.isArray(account.source?.barber_supplies)
          ? account.source.barber_supplies
          : [];

      supplies.forEach((supply, index) => {
        const purchaseDate = String(supply?.purchasedAt || supply?.purchased_at || supply?.date || '').slice(0, 10);
        if (supplyPeriod === 'day' && purchaseDate !== supplySelectedDay) return;
        if (supplyPeriod === 'month' && purchaseDate.slice(0, 7) !== supplySelectedMonth) return;

        const rawQuantity = supply?.quantity ?? supply?.cantidad ?? supply?.qty;
        const quantity = rawQuantity === undefined || rawQuantity === null || rawQuantity === ''
          ? 1
          : Number(rawQuantity);
        const rawUnitPrice = supply?.unitPrice ?? supply?.unit_price ?? supply?.price ?? supply?.precio;
        const rawTotal = supply?.totalPrice ?? supply?.total_price;
        const explicitTotal = rawTotal !== undefined && rawTotal !== null && rawTotal !== ''
          ? Number(rawTotal)
          : null;
        const suppliedUnitPrice = rawUnitPrice !== undefined && rawUnitPrice !== null && rawUnitPrice !== ''
          ? Number(rawUnitPrice)
          : null;
        const unitPrice = suppliedUnitPrice ?? (
          explicitTotal !== null && quantity > 0 ? explicitTotal / quantity : NaN
        );
        const subtotal = explicitTotal ?? unitPrice * quantity;
        if (!Number.isFinite(quantity) || quantity <= 0
          || !Number.isFinite(unitPrice) || unitPrice < 0
          || !Number.isFinite(subtotal) || subtotal < 0
        ) return;

        const name = String(supply?.name || supply?.nombre || supply?.product_name || 'Insumo sin nombre').trim();
        const category = String(supply?.category || supply?.categoria || supply?.category_name || 'Sin categoría').trim();
        const itemKey = `${category.toLocaleLowerCase('es')}:${name.toLocaleLowerCase('es')}`;
        const item = group.items.get(itemKey) || {
          key: `${account.key}:${itemKey}`,
          name,
          category,
          quantity: 0,
          totalSpent: 0,
          purchases: []
        };
        const purchase = {
          key: supply?.id || `${account.key}:${purchaseDate}:${index}`,
          date: purchaseDate || 'Sin fecha',
          quantity,
          unitPrice,
          subtotal
        };
        item.quantity += quantity;
        item.totalSpent += subtotal;
        item.purchases.push(purchase);
        group.items.set(itemKey, item);
        group.totalSpent += subtotal;
        group.totalQuantity += quantity;
        totalSpent += subtotal;
        totalQuantity += quantity;

        const networkItem = networkItems.get(itemKey) || {
          name,
          category,
          quantity: 0,
          totalSpent: 0
        };
        networkItem.quantity += quantity;
        networkItem.totalSpent += subtotal;
        networkItems.set(itemKey, networkItem);
      });

      accountGroups.set(account.key, group);
    });

    const reportAccounts = [...accountGroups.values()]
      .map(account => ({
        ...account,
        items: [...account.items.values()].sort((left, right) => left.name.localeCompare(right.name, 'es'))
      }))
      .sort((left, right) => left.name.localeCompare(right.name, 'es'));
    const reportingAccounts = reportAccounts.filter(account => account.items.length).length;
    const itemRanking = [...networkItems.values()]
      .map(item => ({
        ...item,
        averagePriceCop: item.quantity ? item.totalSpent / item.quantity : 0
      }))
      .sort((left, right) => right.quantity - left.quantity || right.totalSpent - left.totalSpent);

    return {
      accounts: reportAccounts,
      totalSpent,
      totalQuantity,
      averageTicket: reportingAccounts ? totalSpent / reportingAccounts : 0,
      reportingAccounts,
      itemRanking
    };
  }, [accounts, supplyPeriod, supplySelectedDay, supplySelectedMonth]);
  const updateSupplyItemPrice = (itemKey, field, value) => {
    setSupplyItemPriceOverrides(current => ({
      ...current,
      [itemKey]: {
        ...(current[itemKey] || {}),
        [field]: value
      }
    }));
  };
  const supplyBreakdown = useMemo(() => {
    const barberUserIds = new Set(accounts
      .filter(account => account.kind === 'barber')
      .map(account => account.userId)
      .filter(Boolean));
    const groups = new Map();
    let totalQuantity = 0;
    let totalSpent = 0;

    accounts.forEach(account => {
      if (account.kind === 'tenant' && account.userId && barberUserIds.has(account.userId)) return;
      const supplies = Array.isArray(account.source?.barberSupplies)
        ? account.source.barberSupplies
        : Array.isArray(account.source?.barber_supplies)
          ? account.source.barber_supplies
          : [];
      supplies.forEach((supply, index) => {
        const purchaseDate = String(supply?.purchasedAt || supply?.purchased_at || supply?.date || '').slice(0, 10);
        if (purchaseDate.slice(0, 7) !== supplyMonth) return;

        const rawQuantity = supply?.quantity ?? supply?.cantidad ?? supply?.qty;
        const quantity = rawQuantity === undefined || rawQuantity === null || rawQuantity === ''
          ? 1
          : Number(rawQuantity);
        const rawUnitPrice = supply?.unitPrice ?? supply?.unit_price ?? supply?.price ?? supply?.precio;
        const rawTotal = supply?.totalPrice ?? supply?.total_price;
        const explicitTotal = rawTotal !== undefined && rawTotal !== null && rawTotal !== ''
          ? Number(rawTotal)
          : null;
        const suppliedUnitPrice = rawUnitPrice !== undefined && rawUnitPrice !== null && rawUnitPrice !== ''
          ? Number(rawUnitPrice)
          : null;
        const unitPrice = suppliedUnitPrice ?? (
          explicitTotal !== null && quantity > 0 ? explicitTotal / quantity : NaN
        );
        const subtotal = explicitTotal ?? unitPrice * quantity;
        if (!Number.isFinite(quantity) || quantity <= 0
          || !Number.isFinite(unitPrice) || unitPrice < 0
          || !Number.isFinite(subtotal) || subtotal < 0
        ) return;

        const group = groups.get(account.key) || {
          key: account.key,
          name: account.name,
          role: account.role,
          location: account.location,
          totalSpent: 0,
          items: []
        };
        group.totalSpent += subtotal;
        group.items.push({
          key: supply?.id || `${account.key}:${purchaseDate}:${index}`,
          name: String(supply?.name || supply?.nombre || supply?.product_name || 'Insumo sin nombre').trim(),
          category: String(supply?.category || supply?.categoria || supply?.category_name || 'Sin categoría').trim(),
          quantity,
          unitPrice,
          subtotal
        });
        groups.set(account.key, group);
        totalQuantity += quantity;
        totalSpent += subtotal;
      });
    });

    return {
      accounts: [...groups.values()].sort((left, right) => left.name.localeCompare(right.name, 'es')),
      totalQuantity,
      totalSpent,
      averageUnitPrice: totalQuantity ? totalSpent / totalQuantity : 0
    };
  }, [accounts, supplyMonth]);
  const wholesaleCostValue = wholesaleUnitCost.trim() === '' ? null : Number(wholesaleUnitCost);
  const suggestedSaleValue = suggestedSalePrice.trim() === '' ? null : Number(suggestedSalePrice);
  const hasValidSimulatorPrices = Number.isFinite(wholesaleCostValue)
    && wholesaleCostValue >= 0
    && Number.isFinite(suggestedSaleValue)
    && suggestedSaleValue >= 0;
  const estimatedUserSavings = hasValidSimulatorPrices
    ? (supplyBreakdown.averageUnitPrice - suggestedSaleValue) * supplyBreakdown.totalQuantity
    : null;
  const estimatedDeveloperProfit = hasValidSimulatorPrices
    ? (suggestedSaleValue - wholesaleCostValue) * supplyBreakdown.totalQuantity
    : null;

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

  const toggleSelfManagementAccess = async (account) => {
    setBusyKey(account.key);
    try {
      await onToggleSelfManagementAccess(account, account.source.barberSelfManagementEnabled !== true);
    } catch (error) {
      window.alert(error.message || 'No se pudo actualizar el permiso de autogestión de la sede.');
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
    const membership = membershipOverrides[account.key] || {};
    const selectedSaasPlanId = Object.prototype.hasOwnProperty.call(selectedSaasPlans, account.key)
      ? selectedSaasPlans[account.key]
      : account.source.saasPlanId || '';
    const selectedSaasPlan = saasPlans.find(item => String(item.id) === String(selectedSaasPlanId));
    const selectedComponents = getSelectedPlanComponents(account);
    const selectedModules = membership.modules
      || account.source.modules
      || selectedComponents?.modules
      || (getAccountModules ? getAccountModules(account.source) : account.source.modules);
    const quickTurnEnabled = membership.quickTurnEnabled ?? (account.source.quick_turn_enabled === true);
    if (plan.kind !== 'indefinite' && (!Number.isInteger(days) || days < 1 || days > 3650)) {
      window.alert('Ingresa una cantidad válida de días (1–3650).');
      return;
    }
    if (account.kind !== 'barber') {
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
          priceCop: Number(membershipOverrides[account.key]?.priceCop ?? account.source.priceCop) || 0,
          ...(selectedModules && Object.keys(selectedModules).length ? { modules: selectedModules } : {}),
          quickTurnEnabled
        } : {})
      });
    } catch (error) {
      window.alert(`No se pudo aplicar o renovar la cuenta:\n${describeError(error)}`);
    } finally {
      setBusyKey('');
    }
  };

  return (
    <>
    <details style={{ backgroundColor: '#0f172a', border: '1px solid #475569', borderRadius: '12px' }}>
      <summary style={{ padding: '16px', color: '#e2e8f0', fontSize: '14px', fontWeight: 'bold', cursor: 'pointer' }}>
        Control Global de Cuentas y Barberos
      </summary>
      <section style={{ padding: '0 16px 16px' }}>
      <p style={{ margin: '0 0 12px', color: '#94a3b8', fontSize: '11px' }}>
        Busca barberías administradas, ADM, barberos y perfiles independientes. Los ingresos corresponden a citas completadas del mes actual.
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
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
        <input
          type="search"
          value={filter}
          onChange={event => setFilter(event.target.value)}
          placeholder="Nombre, responsable, correo o usuario"
          aria-label="Filtrar cuentas por nombre, responsable o correo"
          style={{ flex: '1 1 260px', maxWidth: '420px', boxSizing: 'border-box', backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', padding: '8px', borderRadius: '6px', fontSize: '12px' }}
        />
        <select
          value={filterType}
          onChange={event => setFilterType(event.target.value)}
          aria-label="Tipo de cuenta"
          style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', padding: '8px', borderRadius: '6px', fontSize: '12px' }}
        >
          <option value="all">Todos los tipos</option>
          <option value="tenant">Barberías administradas / ADM</option>
          <option value="independent">Barberos independientes</option>
          <option value="barber">Barberos normales</option>
        </select>
        <select
          value={filterStatus}
          onChange={event => setFilterStatus(event.target.value)}
          aria-label="Estado de cuenta"
          style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', padding: '8px', borderRadius: '6px', fontSize: '12px' }}
        >
          <option value="all">Todos los estados</option>
          <option value="active">Activas</option>
          <option value="inactive">Inactivas</option>
        </select>
      </div>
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
                <td style={{ padding: '9px 8px' }}>
                  {accountRoleLabels[account.source?.role || account.kind] || account.role}
                </td>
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
                    {account.kind === 'tenant' && onToggleSelfManagementAccess && (
                      <div style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', color: account.source.barberSelfManagementEnabled ? '#86efac' : '#94a3b8', fontSize: '10px' }}>
                        <span>Autogestión / nivel superior: {account.source.barberSelfManagementEnabled ? 'Habilitado' : 'Deshabilitado'}</span>
                        <button
                          type="button"
                          aria-label={`${account.source.barberSelfManagementEnabled ? 'Desactivar' : 'Activar'} permiso de autogestión para ${account.name}`}
                          onClick={() => toggleSelfManagementAccess(account)}
                          disabled={busyKey === account.key}
                          style={{ backgroundColor: account.source.barberSelfManagementEnabled ? '#475569' : '#1d4ed8', color: '#fff', border: 0, padding: '5px 7px', borderRadius: '5px', cursor: busyKey === account.key ? 'wait' : 'pointer', fontSize: '10px', fontWeight: 'bold' }}
                        >
                          {busyKey === account.key ? 'Guardando…' : account.source.barberSelfManagementEnabled ? 'Desactivar sede' : 'Activar sede'}
                        </button>
                      </div>
                    )}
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
                    {['tenant', 'independent'].includes(account.kind) && (
                      <label style={{ display: 'flex', alignItems: 'center', gap: '5px', color: '#fbbf24', fontSize: '10px', width: '100%' }}>
                        <input
                          type="checkbox"
                          aria-label={`Cobro sin cita habilitado operativamente para ${account.name}`}
                          checked={membershipOverrides[account.key]?.quickTurnEnabled ?? (account.source.quick_turn_enabled === true)}
                          disabled={busyKey === account.key}
                          onChange={event => setMembershipOverrides(current => ({
                            ...current,
                            [account.key]: { ...current[account.key], quickTurnEnabled: event.target.checked }
                          }))}
                        />
                        Cobro sin cita habilitado operativamente
                      </label>
                    )}
                    <div style={{ minWidth: '300px' }}>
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
                                const modules = getPlanComponents
                                  ? getPlanComponents(selected, account.kind === 'tenant' ? 'barbershop' : 'independent').modules
                                  : {};
                                setSelectedPlans(current => ({ ...current, [account.key]: { kind: 'preset', days: Number(selected.duration_days) } }));
                                setMembershipOverrides(current => ({
                                  ...current,
                                  [account.key]: {
                                    ...current[account.key],
                                    maxBarbers: Number(selected.max_barbers),
                                    priceCop: Number(selected.price_cop),
                                    modules,
                                    quickTurnEnabled: getModuleState(modules, 'quickTurn') === 'active'
                                  }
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
                          <fieldset aria-label={`Módulos de ${account.name}`} style={{ display: 'grid', gridTemplateColumns: 'minmax(100px, 0.8fr) minmax(150px, 1.2fr)', gap: '6px', margin: '5px 0 0', padding: '6px', border: '1px solid #475569', borderRadius: '5px', color: '#cbd5e1', fontSize: '9px' }}>
                            <legend style={{ color: '#a5b4fc', padding: '0 3px' }}>Perfil del plan</legend>
                            <div style={{ borderRight: '1px solid #334155', paddingRight: '6px' }}>
                              <strong style={{ display: 'block', color: '#93c5fd', marginBottom: '4px' }}>Perfil Básico</strong>
                              {account.kind === 'tenant'
                                ? 'Atender citas, crear barberos y administrar sillas.'
                                : 'Atender y gestionar las citas del perfil independiente.'}
                            </div>
                            <div style={{ display: 'grid', gap: '4px' }}>
                              <strong style={{ color: '#c4b5fd' }}>Perfil Superior</strong>
                              {saasModuleOptions
                                .filter(({ roles }) => !roles || roles.includes(account.kind === 'tenant' ? 'barbershop' : 'independent'))
                                .map(({ key, label }) => {
                                  const selectedModules = membershipOverrides[account.key]?.modules
                                    || account.source.modules
                                    || getSelectedPlanComponents(account)?.modules
                                    || (getAccountModules ? getAccountModules(account.source) : account.source.modules)
                                    || {};
                                  return (
                                    <label key={key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px' }}>
                                      <span>{label}</span>
                                      <select
                                        aria-label={`Estado de ${label} para ${account.name}`}
                                        value={getModuleState(selectedModules, key)}
                                        disabled={busyKey === account.key}
                                        onChange={event => {
                                          const modules = { ...selectedModules, [key]: event.target.value };
                                          setMembershipOverrides(current => ({
                                            ...current,
                                            [account.key]: {
                                              ...current[account.key],
                                              modules,
                                              ...(key === 'quickTurn' ? { quickTurnEnabled: event.target.value === 'active' } : {})
                                            }
                                          }));
                                        }}
                                        style={{ backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', borderRadius: '4px', padding: '2px', fontSize: '9px' }}
                                      >
                                        <option value="active">Activo</option>
                                        <option value="locked">Candado</option>
                                        <option value="hidden">Oculto</option>
                                      </select>
                                    </label>
                                  );
                                })}
                            </div>
                          </fieldset>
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
                      onClick={() => {
                        if (account.kind === 'barber') {
                          onViewBarber(account.source);
                        } else if (account.kind === 'independent') {
                          onViewIndependent(account.source);
                        } else {
                          onViewTenant(account.source);
                        }
                      }}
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
    </details>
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
              Detalle de compras registradas por barberos de sede, independientes y administradores que atienden clientes.
            </p>
            <div style={{ display: 'flex', alignItems: 'end', gap: '8px', flexWrap: 'wrap' }}>
              <label style={{ color: '#cbd5e1', fontSize: '10px' }}>
                Periodo
                <select
                  aria-label="Periodo de inteligencia de insumos"
                  value={supplyPeriod}
                  onChange={event => setSupplyPeriod(event.target.value)}
                  style={{ display: 'block', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', borderRadius: '5px', padding: '6px' }}
                >
                  <option value="day">Día</option>
                  <option value="month">Mes</option>
                  <option value="all_time">Acumulado</option>
                </select>
              </label>
              {supplyPeriod === 'day' && (
                <label style={{ color: '#cbd5e1', fontSize: '10px' }}>
                  Día
                  <input
                    aria-label="Día de inteligencia de insumos"
                    type="date"
                    value={supplySelectedDay}
                    onChange={event => setSupplySelectedDay(event.target.value)}
                    style={{ display: 'block', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', borderRadius: '5px', padding: '6px' }}
                  />
                </label>
              )}
              {supplyPeriod === 'month' && (
                <label style={{ color: '#cbd5e1', fontSize: '10px' }}>
                  Mes
                  <input
                    aria-label="Mes de inteligencia de insumos"
                    type="month"
                    value={supplySelectedMonth}
                    onChange={event => setSupplySelectedMonth(event.target.value)}
                    style={{ display: 'block', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', borderRadius: '5px', padding: '6px' }}
                  />
                </label>
              )}
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '8px', marginBottom: '10px' }}>
            <div style={{ backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '6px', padding: '9px' }}>
              <span style={{ display: 'block', color: '#94a3b8', fontSize: '9px' }}>Total gastado en el período</span>
              <strong style={{ color: '#fbbf24', fontSize: '13px' }}>{currencyFormatter.format(supplyIntelligence.totalSpent)}</strong>
            </div>
            <div style={{ backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '6px', padding: '9px' }}>
              <span style={{ display: 'block', color: '#94a3b8', fontSize: '9px' }}>Gasto promedio por cuenta con compras</span>
              <strong style={{ color: '#e2e8f0', fontSize: '13px' }}>{currencyFormatter.format(supplyIntelligence.averageTicket)}</strong>
              <span style={{ display: 'block', color: '#64748b', fontSize: '9px' }}>{supplyIntelligence.reportingAccounts} cuentas reportantes</span>
            </div>
            <div style={{ backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '6px', padding: '9px' }}>
              <span style={{ display: 'block', color: '#94a3b8', fontSize: '9px' }}>Unidades de insumos reportadas</span>
              <strong style={{ color: '#e2e8f0', fontSize: '13px' }}>{supplyIntelligence.totalQuantity.toLocaleString('es-CO', { maximumFractionDigits: 2 })}</strong>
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
          <div style={{ display: 'grid', gap: '8px' }}>
            <h4 style={{ margin: '2px 0', color: '#fbbf24', fontSize: '11px' }}>Detalle por barbero y cuenta</h4>
            {supplyIntelligence.accounts.map(account => (
              <article key={account.key} style={{ backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '7px', padding: '9px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px', marginBottom: '8px' }}>
                  <div>
                    <strong style={{ color: '#e2e8f0', fontSize: '11px' }}>{account.name}</strong>
                    <span style={{ display: 'block', color: '#94a3b8', fontSize: '9px' }}>{account.role} · {account.location}</span>
                  </div>
                  <span style={{ color: '#fbbf24', fontSize: '10px' }}>Total gastado en el período: <strong>{currencyFormatter.format(account.totalSpent)}</strong></span>
                </div>
                {account.items.map(item => {
                  const priceDraft = supplyItemPriceOverrides[item.key] || {};
                  const supplierText = String(priceDraft.supplierPrice ?? '');
                  const suggestedText = String(priceDraft.suggestedPrice ?? '');
                  const supplierPrice = supplierText.trim() === '' ? null : Number(supplierText);
                  const suggestedPrice = suggestedText.trim() === '' ? null : Number(suggestedText);
                  const hasSupplierPrice = Number.isFinite(supplierPrice) && supplierPrice >= 0;
                  const hasSuggestedPrice = Number.isFinite(suggestedPrice) && suggestedPrice >= 0;
                  const suggestedPeriodSpend = hasSuggestedPrice ? suggestedPrice * item.quantity : null;
                  const userSavings = suggestedPeriodSpend === null ? null : item.totalSpent - suggestedPeriodSpend;
                  const developerMargin = hasSupplierPrice && hasSuggestedPrice
                    ? (suggestedPrice - supplierPrice) * item.quantity
                    : null;

                  return (
                    <section key={item.key} style={{ borderTop: '1px solid #1e293b', paddingTop: '8px', marginTop: '8px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px', marginBottom: '7px' }}>
                        <div>
                          <strong style={{ color: '#cbd5e1', fontSize: '10px' }}>{item.name}</strong>
                          <span style={{ color: '#94a3b8', fontSize: '9px' }}> · {item.category} · {item.quantity.toLocaleString('es-CO', { maximumFractionDigits: 2 })} unidades</span>
                        </div>
                        <span style={{ color: '#94a3b8', fontSize: '9px' }}>Gasto registrado: <strong style={{ color: '#e2e8f0' }}>{currencyFormatter.format(item.totalSpent)}</strong></span>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '7px', marginBottom: '7px' }}>
                        <label style={{ color: '#cbd5e1', fontSize: '9px' }}>
                          Precio proveedor COP
                          <input
                            aria-label={`Precio proveedor COP ${account.name} ${item.name}`}
                            type="number"
                            min="0"
                            step="1"
                            value={supplierText}
                            onChange={event => updateSupplyItemPrice(item.key, 'supplierPrice', event.target.value)}
                            style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '3px', backgroundColor: '#0f172a', color: '#fff', border: '1px solid #475569', borderRadius: '4px', padding: '5px' }}
                          />
                        </label>
                        <label style={{ color: '#cbd5e1', fontSize: '9px' }}>
                          Precio sugerido de venta COP
                          <input
                            aria-label={`Precio sugerido COP ${account.name} ${item.name}`}
                            type="number"
                            min="0"
                            step="1"
                            value={suggestedText}
                            onChange={event => updateSupplyItemPrice(item.key, 'suggestedPrice', event.target.value)}
                            style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '3px', backgroundColor: '#0f172a', color: '#fff', border: '1px solid #475569', borderRadius: '4px', padding: '5px' }}
                          />
                        </label>
                        <div style={{ alignSelf: 'end', color: '#94a3b8', fontSize: '9px' }}>
                          Pago actual del período: <strong style={{ color: '#e2e8f0' }}>{currencyFormatter.format(item.totalSpent)}</strong>
                          {suggestedPeriodSpend !== null && <> · al sugerido: <strong style={{ color: '#67e8f9' }}>{currencyFormatter.format(suggestedPeriodSpend)}</strong></>}
                        </div>
                        <div style={{ alignSelf: 'end', color: '#94a3b8', fontSize: '9px' }}>
                          Ahorro estimado del barbero: <output aria-label={`Ahorro estimado ${account.name} ${item.name}`} style={{ color: '#34d399', fontWeight: 'bold' }}>{userSavings === null ? 'Ingresa precio sugerido' : currencyFormatter.format(userSavings)}</output>
                        </div>
                        <div style={{ alignSelf: 'end', color: '#94a3b8', fontSize: '9px' }}>
                          Margen estimado desarrollador: <output aria-label={`Margen estimado desarrollador ${account.name} ${item.name}`} style={{ color: '#fbbf24', fontWeight: 'bold' }}>{developerMargin === null ? 'Ingresa ambos precios' : currencyFormatter.format(developerMargin)}</output>
                        </div>
                      </div>
                      <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', minWidth: '540px', borderCollapse: 'collapse', fontSize: '9px', textAlign: 'left' }}>
                          <thead>
                            <tr style={{ color: '#94a3b8', borderBottom: '1px solid #334155' }}>
                              {['Fecha / día', 'Insumo', 'Cantidad', 'Precio unitario COP', 'Subtotal COP'].map(label => (
                                <th key={label} scope="col" style={{ padding: '5px' }}>{label}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {item.purchases.map(purchase => (
                              <tr key={purchase.key} style={{ color: '#cbd5e1', borderBottom: '1px solid #1e293b' }}>
                                <td style={{ padding: '5px' }}>{purchase.date}</td>
                                <td style={{ padding: '5px' }}>{item.name}</td>
                                <td style={{ padding: '5px' }}>{purchase.quantity.toLocaleString('es-CO', { maximumFractionDigits: 2 })}</td>
                                <td style={{ padding: '5px' }}>{currencyFormatter.format(purchase.unitPrice)}</td>
                                <td style={{ padding: '5px' }}>{currencyFormatter.format(purchase.subtotal)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </section>
                  );
                })}
                {!account.items.length && <p style={{ margin: 0, color: '#64748b', fontSize: '9px' }}>Sin compras registradas en este período.</p>}
              </article>
            ))}
            {!supplyIntelligence.accounts.length && <p style={{ margin: 0, color: '#94a3b8', fontSize: '10px' }}>No hay cuentas de barberos o sedes disponibles.</p>}
          </div>
        </div>
      )}
    </section>
    <section aria-label="Desglose de Insumos y Margen Mayorista" style={{ backgroundColor: '#0f172a', border: '1px solid #0e7490', borderRadius: '10px', marginTop: '12px', padding: '12px' }}>
      <button
        type="button"
        aria-expanded={supplyBreakdownExpanded}
        onClick={() => setSupplyBreakdownExpanded(current => !current)}
        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', background: 'none', border: 0, padding: 0, color: '#67e8f9', fontSize: '13px', fontWeight: 'bold', textAlign: 'left', cursor: 'pointer' }}
      >
        Desglose de Insumos y Margen Mayorista
        <span aria-hidden="true">{supplyBreakdownExpanded ? '−' : '+'}</span>
      </button>
      {supplyBreakdownExpanded && (
        <div style={{ display: 'grid', gap: '10px', marginTop: '10px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'end', gap: '10px' }}>
            <p style={{ margin: 0, color: '#94a3b8', fontSize: '10px' }}>
              Cálculo de solo lectura con las compras registradas por barberos, perfiles independientes y sedes.
            </p>
            <label style={{ color: '#cbd5e1', fontSize: '10px' }}>
              Mes de compras
              <input
                aria-label="Mes del desglose de insumos"
                type="month"
                value={supplyMonth}
                onChange={event => setSupplyMonth(event.target.value)}
                style={{ display: 'block', marginTop: '4px', backgroundColor: '#020617', color: '#fff', border: '1px solid #475569', borderRadius: '5px', padding: '6px' }}
              />
            </label>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '8px' }}>
            <div style={{ backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '6px', padding: '9px' }}>
              <span style={{ display: 'block', color: '#94a3b8', fontSize: '9px' }}>Gasto mensual total de la plataforma</span>
              <strong style={{ color: '#67e8f9', fontSize: '13px' }}>{currencyFormatter.format(supplyBreakdown.totalSpent)}</strong>
            </div>
            <div style={{ backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '6px', padding: '9px' }}>
              <span style={{ display: 'block', color: '#94a3b8', fontSize: '9px' }}>Cuentas con compras registradas</span>
              <strong style={{ color: '#e2e8f0', fontSize: '13px' }}>{supplyBreakdown.accounts.length}</strong>
            </div>
            <div style={{ backgroundColor: '#020617', border: '1px solid #334155', borderRadius: '6px', padding: '9px' }}>
              <span style={{ display: 'block', color: '#94a3b8', fontSize: '9px' }}>Unidades reportadas</span>
              <strong style={{ color: '#e2e8f0', fontSize: '13px' }}>{supplyBreakdown.totalQuantity.toLocaleString('es-CO', { maximumFractionDigits: 2 })}</strong>
            </div>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', minWidth: '760px', borderCollapse: 'collapse', fontSize: '10px', textAlign: 'left' }}>
              <thead>
                <tr style={{ color: '#cbd5e1', borderBottom: '1px solid #475569' }}>
                  {['Cuenta / barbero', 'Insumo / categoría', 'Cantidad', 'Valor unitario COP', 'Subtotal COP', 'Gasto mensual por cuenta'].map(label => (
                    <th key={label} scope="col" style={{ padding: '7px 6px' }}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {supplyBreakdown.accounts.flatMap(account => account.items.map((item, index) => (
                  <tr key={`${account.key}:${item.key}`} style={{ color: '#e2e8f0', borderBottom: '1px solid #1e293b' }}>
                    <td style={{ padding: '7px 6px' }}>
                      {index === 0 && <>
                        <strong>{account.name}</strong>
                        <span style={{ display: 'block', color: '#94a3b8', fontSize: '9px' }}>{account.role} · {account.location}</span>
                      </>}
                    </td>
                    <td style={{ padding: '7px 6px' }}>
                      {item.name}
                      <span style={{ display: 'block', color: '#94a3b8', fontSize: '9px' }}>{item.category}</span>
                    </td>
                    <td style={{ padding: '7px 6px' }}>{item.quantity.toLocaleString('es-CO', { maximumFractionDigits: 2 })}</td>
                    <td style={{ padding: '7px 6px' }}>{currencyFormatter.format(item.unitPrice)}</td>
                    <td style={{ padding: '7px 6px' }}>{currencyFormatter.format(item.subtotal)}</td>
                    <td style={{ padding: '7px 6px', color: '#67e8f9' }}>{index === 0 ? currencyFormatter.format(account.totalSpent) : ''}</td>
                  </tr>
                )))}
                {!supplyBreakdown.accounts.length && (
                  <tr>
                    <td colSpan="6" style={{ padding: '10px 6px', color: '#94a3b8', textAlign: 'center' }}>No hay compras registradas para este mes.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div style={{ backgroundColor: '#020617', border: '1px solid #155e75', borderRadius: '7px', padding: '10px' }}>
            <h4 style={{ margin: '0 0 4px', color: '#67e8f9', fontSize: '11px' }}>Simulador mayorista (estimación, no modifica compras ni precios)</h4>
            <p style={{ margin: '0 0 9px', color: '#94a3b8', fontSize: '9px' }}>
              Proyecta el costo y precio sugerido sobre las unidades reportadas este mes. El ahorro compara el precio sugerido con el precio unitario promedio registrado.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '8px', marginBottom: '8px' }}>
              <label style={{ color: '#cbd5e1', fontSize: '10px' }}>
                Costo mayorista unitario COP
                <input
                  aria-label="Costo mayorista unitario COP"
                  type="number"
                  min="0"
                  step="1"
                  value={wholesaleUnitCost}
                  onChange={event => setWholesaleUnitCost(event.target.value)}
                  style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '4px', backgroundColor: '#0f172a', color: '#fff', border: '1px solid #475569', borderRadius: '5px', padding: '6px' }}
                />
              </label>
              <label style={{ color: '#cbd5e1', fontSize: '10px' }}>
                Precio sugerido de venta COP
                <input
                  aria-label="Precio sugerido de venta COP"
                  type="number"
                  min="0"
                  step="1"
                  value={suggestedSalePrice}
                  onChange={event => setSuggestedSalePrice(event.target.value)}
                  style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '4px', backgroundColor: '#0f172a', color: '#fff', border: '1px solid #475569', borderRadius: '5px', padding: '6px' }}
                />
              </label>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px' }}>
              <div>
                <span style={{ display: 'block', color: '#94a3b8', fontSize: '9px' }}>Ahorro estimado del usuario</span>
                <output aria-label="Ahorro estimado del usuario" style={{ display: 'block', color: '#34d399', fontSize: '12px', fontWeight: 'bold' }}>{estimatedUserSavings === null ? 'Ingresa ambos precios' : currencyFormatter.format(estimatedUserSavings)}</output>
              </div>
              <div>
                <span style={{ display: 'block', color: '#94a3b8', fontSize: '9px' }}>Ganancia potencial estimada del desarrollador</span>
                <output aria-label="Ganancia potencial estimada del desarrollador" style={{ display: 'block', color: '#fbbf24', fontSize: '12px', fontWeight: 'bold' }}>{estimatedDeveloperProfit === null ? 'Ingresa ambos precios' : currencyFormatter.format(estimatedDeveloperProfit)}</output>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
    <details aria-label="Análisis por sede y sugerencia de tarifa" style={{ backgroundColor: '#0f172a', border: '1px solid #a16207', padding: '16px', borderRadius: '12px', marginTop: '12px' }}>
      <summary style={{ margin: '0 0 5px', color: '#fbbf24', fontSize: '14px', fontWeight: 'bold', cursor: 'pointer' }}>Análisis por sede y sugerencia de tarifa</summary>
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
    </details>
    {selectedAccount && (
      <AccountInspectionPanel
        account={selectedAccount}
        onClose={() => setSelectedAccount(null)}
      />
    )}
    </>
  );
}
