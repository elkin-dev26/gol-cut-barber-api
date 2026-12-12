const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_GRACE_DAYS = 3;
const PIN_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

const normalizeNoticeIdentity = (value) => String(value || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .trim()
  .toLowerCase()
  .replace(/\s+/g, ' ');

const normalizeNoticeScope = (value) => {
  const scope = normalizeNoticeIdentity(value);
  if (scope === 'tenant' || scope === 'barbershop') return 'barbershop';
  if (scope === 'user' || scope === 'specific_user' || scope === 'specific') return 'user';
  return scope;
};

const noticeValuesMatch = (targets, identities) => {
  const normalizedIdentities = identities
    .map(normalizeNoticeIdentity)
    .filter(Boolean);
  return targets
    .map(normalizeNoticeIdentity)
    .filter(Boolean)
    .some(target => normalizedIdentities.includes(target));
};

export const isPlatformNoticeForAudience = (notice, audience = {}) => {
  const scopes = [notice?.scope, notice?.target_scope]
    .map(normalizeNoticeScope)
    .filter(Boolean);
  if (scopes.includes('all')) return true;

  const targetIds = [notice?.target_id, notice?.target_user_id];
  if (scopes.includes('barbershop') && noticeValuesMatch(
    [notice?.target_id, notice?.target_tenant_id],
    [audience.tenantId]
  )) return true;

  const barberIdentities = [
    audience.barberId,
    audience.barberUserId,
    audience.barberUsername,
    audience.barberName,
    audience.userId
  ];
  if (
    (scopes.includes('user') || scopes.includes('barber'))
    && noticeValuesMatch(targetIds, [
      audience.userId,
      ...barberIdentities
    ])
  ) return true;

  return false;
};

const timestamp = (value) => {
  const parsed = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : null;
};

const requireResult = ({ data, error }, message) => {
  if (error) throw error;
  if (!data) throw new Error(message);
  return data;
};

const updateDeveloperConfig = async (supabase, config, changes) => {
  if (!config || config.id === undefined || config.id === null) {
    throw new Error('No se pudo identificar la configuración del desarrollador.');
  }
  const result = await supabase
    .from('platform_developer_config')
    .update(changes)
    .eq('id', config.id)
    .select('*')
    .maybeSingle();
  return requireResult(result, 'No se encontró la configuración del desarrollador para actualizar.');
};

export const updateDeveloperConfigFields = updateDeveloperConfig;

const loadUsedActivationCodes = async (supabase, fields) => {
  const pageSize = 1000;
  const codes = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase
      .from('activation_codes')
      .select(fields)
      .eq('status', 'used')
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    const page = data || [];
    codes.push(...page);
    if (page.length < pageSize) break;
  }

  return codes;
};

const sumActivationCodeRevenue = (codes) => codes.reduce((result, code) => {
  const amount = Number(code.price_cop) || 0;
  if (code.plan_type === 'independent') result.independent += amount;
  if (code.plan_type === 'shop') result.shop += amount;
  return result;
}, { independent: 0, shop: 0 });

export const loadActivationCodeRevenue = async (supabase) => {
  const codes = await loadUsedActivationCodes(supabase, 'plan_type,price_cop');
  const totals = sumActivationCodeRevenue(codes);
  return { ...totals, total: totals.independent + totals.shop };
};

export const loadActivationCodeFinancials = async (supabase, now = new Date()) => {
  const codes = await loadUsedActivationCodes(supabase, 'plan_type,price_cop,used_at');
  const totals = sumActivationCodeRevenue(codes);
  const currentTime = timestamp(now);
  if (currentTime === null) throw new Error('La fecha actual para el resumen de ingresos no es válida.');

  const currentDate = new Date(currentTime);
  const dayStart = new Date(currentDate.getFullYear(), currentDate.getMonth(), currentDate.getDate()).getTime();
  const yesterdayStart = new Date(currentDate.getFullYear(), currentDate.getMonth(), currentDate.getDate() - 1).getTime();
  const tomorrowStart = new Date(currentDate.getFullYear(), currentDate.getMonth(), currentDate.getDate() + 1).getTime();
  const currentMonthStart = new Date(currentDate.getFullYear(), currentDate.getMonth(), 1).getTime();
  const previousMonthStart = new Date(currentDate.getFullYear(), currentDate.getMonth() - 1, 1).getTime();
  const nextMonthStart = new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 1).getTime();
  const currentYearStart = new Date(currentDate.getFullYear(), 0, 1).getTime();
  const previousYearStart = new Date(currentDate.getFullYear() - 1, 0, 1).getTime();
  const nextYearStart = new Date(currentDate.getFullYear() + 1, 0, 1).getTime();
  const periods = {
    today: 0,
    yesterday: 0,
    currentMonth: 0,
    previousMonth: 0,
    currentYear: 0,
    previousYear: 0
  };

  codes.forEach(code => {
    const usedAt = timestamp(code.used_at);
    if (usedAt === null) return;
    const amount = Number(code.price_cop) || 0;
    if (usedAt >= dayStart && usedAt < tomorrowStart) periods.today += amount;
    if (usedAt >= yesterdayStart && usedAt < dayStart) periods.yesterday += amount;
    if (usedAt >= currentMonthStart && usedAt < nextMonthStart) periods.currentMonth += amount;
    if (usedAt >= previousMonthStart && usedAt < currentMonthStart) periods.previousMonth += amount;
    if (usedAt >= currentYearStart && usedAt < nextYearStart) periods.currentYear += amount;
    if (usedAt >= previousYearStart && usedAt < currentYearStart) periods.previousYear += amount;
  });

  return { ...totals, total: totals.independent + totals.shop, periods };
};

const createActivationPin = () => {
  if (!window.crypto?.getRandomValues) {
    throw new Error('El navegador no ofrece un generador seguro para crear el PIN.');
  }
  const bytes = new Uint8Array(12);
  window.crypto.getRandomValues(bytes);
  const suffix = Array.from(bytes, byte => PIN_ALPHABET[byte % PIN_ALPHABET.length]).join('');
  return `GCB-${suffix}`;
};

export const createActivationCode = async (
  supabase,
  { days, planType, priceCop }
) => {
  const durationDays = Number(days);
  const price = Number(priceCop);
  if (!Number.isInteger(durationDays) || durationDays < 1) {
    throw new Error('Los días del PIN deben ser un entero igual o mayor a 1.');
  }
  if (!['independent', 'shop'].includes(planType)) {
    throw new Error('Selecciona un tipo de plan válido.');
  }
  if (!Number.isInteger(price) || price < 1) {
    throw new Error('El valor del PIN debe ser un monto entero en COP mayor que cero.');
  }

  const code = createActivationPin();
  const { data, error } = await supabase
    .from('activation_codes')
    .insert({
      code,
      status: 'available',
      days: durationDays,
      plan_type: planType,
      price_cop: price
    })
    .select('*')
    .single();
  if (error) throw error;
  if (!data) throw new Error('No se creó el registro del PIN de activación.');
  return data;
};

export const evaluateAutoSubscriptionLock = (account, developerConfig, now = new Date()) => {
  if (
    developerConfig?.auto_billing_enabled !== true
    || account?.auto_expiration_exempt === true
    || account?.isIndefinite === true
    || account?.is_indefinite === true
  ) return false;

  const currentTime = timestamp(now);
  const planExpiresAt = account?.expiresAt || account?.expires_at
    ? timestamp(account.expiresAt || account.expires_at)
    : null;
  if (currentTime === null || (planExpiresAt !== null && currentTime <= planExpiresAt)) return false;

  const expiresAt = timestamp(account?.subscription_expires_at);
  if (expiresAt === null) return false;

  const configuredGraceDays = developerConfig.grace_days === null || developerConfig.grace_days === undefined
    ? DEFAULT_GRACE_DAYS
    : Number(developerConfig.grace_days);
  const graceDays = Number.isFinite(configuredGraceDays) && configuredGraceDays >= 0
    ? configuredGraceDays
    : DEFAULT_GRACE_DAYS;
  return currentTime > expiresAt + graceDays * DAY_MS;
};

export const updateManualAccountLock = async (
  supabase,
  { targetKind, targetId, userId, locked, now = new Date() }
) => {
  if (!supabase || typeof supabase.from !== 'function') {
    throw new Error('Supabase no está disponible para guardar el bloqueo manual.');
  }
  if (typeof locked !== 'boolean') throw new Error('El estado del bloqueo manual no es válido.');
  if (!['tenant', 'booking_entity'].includes(targetKind) || !targetId) {
    throw new Error('No se pudo identificar la cuenta para actualizar el bloqueo manual.');
  }
  const currentTime = timestamp(now);
  if (currentTime === null) throw new Error('La fecha del bloqueo manual no es válida.');
  const disabledAt = locked ? new Date(currentTime).toISOString() : null;

  if (targetKind === 'tenant') {
    if (!userId) throw new Error('No se encontró el perfil de usuario administrador de la sede.');
    const profileRead = await supabase
      .from('user_profiles')
      .select('id,disabled_at')
      .eq('id', userId)
      .maybeSingle();
    if (profileRead.error) throw profileRead.error;
    if (!profileRead.data) throw new Error('No se encontró el perfil administrador para bloquear la sede.');
    const profileUpdate = await supabase
      .from('user_profiles')
      .update({ disabled_at: disabledAt })
      .eq('id', userId)
      .select('id,disabled_at')
      .maybeSingle();
    return {
      profile: requireResult(profileUpdate, 'No se pudo guardar el bloqueo del administrador.'),
      entity: null
    };
  }

  const entityRead = await supabase
    .from('booking_entities')
    .select('id,user_id,access_blocked')
    .eq('id', targetId)
    .maybeSingle();
  if (entityRead.error) throw entityRead.error;
  if (!entityRead.data) throw new Error('No se encontró la entidad de reserva para bloquear.');
  const profileId = userId || entityRead.data.user_id;
  if (!profileId) throw new Error('No se encontró el perfil de usuario asociado al barbero.');
  if (entityRead.data.user_id && String(entityRead.data.user_id) !== String(profileId)) {
    throw new Error('El perfil de usuario no coincide con la entidad de reserva.');
  }

  const profileRead = await supabase
    .from('user_profiles')
    .select('id,disabled_at')
    .eq('id', profileId)
    .maybeSingle();
  if (profileRead.error) throw profileRead.error;
  if (!profileRead.data) throw new Error('No se encontró el perfil del barbero para bloquear.');

  const profileUpdate = await supabase
    .from('user_profiles')
    .update({ disabled_at: disabledAt })
    .eq('id', profileId)
    .select('id,disabled_at')
    .maybeSingle();
  const updatedProfile = requireResult(profileUpdate, 'No se pudo guardar el bloqueo del perfil.');

  try {
    const entityUpdate = await supabase
      .from('booking_entities')
      .update({ access_blocked: locked })
      .eq('id', targetId)
      .select('id,user_id,access_blocked,active')
      .maybeSingle();
    const updatedEntity = requireResult(entityUpdate, 'No se pudo guardar el bloqueo de la entidad.');
    return { profile: updatedProfile, entity: updatedEntity };
  } catch (error) {
    try {
      const rollback = await supabase
        .from('user_profiles')
        .update({ disabled_at: profileRead.data.disabled_at || null })
        .eq('id', profileId)
        .select('id')
        .maybeSingle();
      requireResult(rollback, 'No se pudo restaurar el estado anterior del perfil.');
    } catch (rollbackError) {
      throw new Error(`No se pudo actualizar la entidad (${error.message}) ni restaurar el perfil (${rollbackError.message}).`);
    }
    throw error;
  }
};

const normalizeSupplyLabel = (value) => String(value || '')
  .trim()
  .replace(/\s+/g, ' ')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLocaleLowerCase('es');

const localDateKey = (date) => (
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
);

export const aggregateSupplyConsumption = (
  accounts,
  { period = 'current_month', now = new Date() } = {}
) => {
  if (!['current_month', 'previous_month', 'all_time'].includes(period)) {
    throw new Error('El periodo de consumo de insumos no es válido.');
  }
  const currentTime = timestamp(now);
  if (currentTime === null) throw new Error('La fecha para el análisis de insumos no es válida.');

  const currentDate = new Date(currentTime);
  const currentMonthStart = new Date(currentDate.getFullYear(), currentDate.getMonth(), 1);
  const nextMonthStart = new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 1);
  const periodStart = period === 'previous_month'
    ? new Date(currentDate.getFullYear(), currentDate.getMonth() - 1, 1)
    : currentMonthStart;
  const periodEnd = period === 'previous_month' ? currentMonthStart : nextMonthStart;
  const startKey = localDateKey(periodStart);
  const endKey = localDateKey(periodEnd);
  const items = new Map();
  const reportingAccounts = new Set();
  let totalSpent = 0;

  (accounts || []).forEach(account => {
    const supplies = Array.isArray(account?.barberSupplies)
      ? account.barberSupplies
      : Array.isArray(account?.barber_supplies)
        ? account.barber_supplies
        : [];
    supplies.forEach(supply => {
      const purchaseDate = String(supply?.purchasedAt || supply?.purchased_at || supply?.date || '').slice(0, 10);
      if (period !== 'all_time' && (!purchaseDate || purchaseDate < startKey || purchaseDate >= endKey)) return;

      const rawQuantity = supply?.quantity ?? supply?.cantidad ?? supply?.qty;
      const quantity = rawQuantity === undefined || rawQuantity === null || rawQuantity === ''
        ? 1
        : Number(rawQuantity);
      const explicitTotal = supply?.totalPrice ?? supply?.total_price;
      const pricePerUnit = Number(supply?.unitPrice ?? supply?.unit_price ?? supply?.price ?? supply?.precio);
      if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(pricePerUnit) || pricePerUnit < 0) return;
      const amount = explicitTotal === undefined || explicitTotal === null || explicitTotal === ''
        ? pricePerUnit * quantity
        : Number(explicitTotal);
      if (!Number.isFinite(amount) || amount < 0) return;

      const displayName = String(supply?.name || supply?.nombre || supply?.product_name || 'Insumo sin nombre')
        .trim()
        .replace(/\s+/g, ' ');
      const displayCategory = String(supply?.category || supply?.categoria || supply?.category_name || 'Sin categoría')
        .trim()
        .replace(/\s+/g, ' ');
      const normalizedName = normalizeSupplyLabel(displayName) || 'insumo sin nombre';
      const normalizedCategory = normalizeSupplyLabel(displayCategory) || 'sin categoria';
      const key = `${normalizedCategory}\u0000${normalizedName}`;
      const item = items.get(key) || {
        name: normalizedName,
        category: normalizedCategory,
        quantity: 0,
        totalSpent: 0
      };
      item.quantity += quantity;
      item.totalSpent += amount;
      items.set(key, item);
      totalSpent += amount;
      const reportingAccountId = account?.id || account?.authUserId || account?.user_id;
      if (reportingAccountId) reportingAccounts.add(reportingAccountId);
    });
  });

  const itemRanking = [...items.entries()]
    .map(([key, item]) => ({
      name: item.name,
      category: item.category,
      quantity: item.quantity,
      averagePriceCop: item.quantity ? item.totalSpent / item.quantity : 0,
      totalSpent: item.totalSpent,
      sortKey: key
    }))
    .sort((left, right) => (
      right.quantity - left.quantity
      || right.totalSpent - left.totalSpent
      || left.sortKey.localeCompare(right.sortKey, 'es')
    ))
    .map(({ sortKey, ...item }) => item);
  const reporterCount = reportingAccounts.size;

  return {
    totalSpent,
    averageTicket: reporterCount ? totalSpent / reporterCount : 0,
    reportingAccounts: reporterCount,
    itemRanking
  };
};

export const isDeveloperAccount = (profile, email, developerConfig) => (
  profile?.role === 'developer'
  || profile?.is_co_developer === true
  || (
    Boolean(email)
    && Boolean(developerConfig?.successor_email)
    && String(email).trim().toLowerCase() === String(developerConfig.successor_email).trim().toLowerCase()
  )
);

export const loadDeveloperConfig = async (supabase) => {
  const { data, error } = await supabase
    .from('platform_developer_config')
    .select('*')
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('No se encontró la fila de configuración del desarrollador.');
  return data;
};

export const assertPlatformBillingAllowed = (developerConfig) => {
  if (developerConfig?.dev_safe_mode_triggered === true) {
    throw new Error('El modo seguro está activo. No se permiten nuevos canjes ni cobros de plataforma.');
  }
};

export const checkDeveloperHeartbeat = async (
  supabase,
  developerConfig,
  profile,
  email,
  now = new Date()
) => {
  const isDeveloper = isDeveloperAccount(profile, email, developerConfig);
  if (!developerConfig) {
    return { config: developerConfig, isDeveloper, safeMode: false };
  }

  if (isDeveloper) {
    const currentTime = timestamp(now);
    if (currentTime === null) throw new Error('La fecha del latido del desarrollador no es válida.');
    const updatedConfig = await updateDeveloperConfig(supabase, developerConfig, {
      dev_last_seen_at: new Date(currentTime).toISOString(),
      dev_safe_mode_triggered: false
    });
    return { config: updatedConfig, isDeveloper, safeMode: false };
  }

  const lastSeenAt = timestamp(developerConfig.dev_last_seen_at);
  const currentTime = timestamp(now);
  const inactivityDays = Number(developerConfig.dev_inactivity_days);
  const heartbeatExpired = developerConfig.dev_heartbeat_enabled === true
    && lastSeenAt !== null
    && currentTime !== null
    && developerConfig.dev_inactivity_days !== null
    && developerConfig.dev_inactivity_days !== undefined
    && Number.isFinite(inactivityDays)
    && inactivityDays >= 0
    && currentTime - lastSeenAt > inactivityDays * DAY_MS;

  if (heartbeatExpired && developerConfig.dev_safe_mode_triggered !== true) {
    const updatedConfig = await updateDeveloperConfig(supabase, developerConfig, {
      dev_safe_mode_triggered: true
    });
    return { config: updatedConfig, isDeveloper, safeMode: true };
  }

  return {
    config: developerConfig,
    isDeveloper,
    safeMode: developerConfig.dev_safe_mode_triggered === true
  };
};

const writeAuditLog = async (supabase, { tenantId, actor, actionType, details }) => {
  const { error } = await supabase.from('audit_logs').insert({
    tenant_id: tenantId || null,
    actor_name: actor.display_name || actor.username || actor.email || 'Desarrollador',
    actor_role: actor.role || 'developer',
    action_type: actionType,
    details_before_after: details
  });
  if (error) throw error;
};

const releaseActivationCode = async (supabase, codeId, actorId, auditColumnsAvailable = true) => {
  let query = supabase
    .from('activation_codes')
    .update(auditColumnsAvailable
      ? { status: 'available', redeemed_by: null, redeemed_at: null, used_at: null }
      : { status: 'available' })
    .eq('id', codeId)
    .eq('status', 'used');
  if (auditColumnsAvailable) query = query.eq('redeemed_by', actorId);
  const { error } = await query;
  if (error) throw error;
};

const isMissingActivationAuditColumn = (error) => {
  if (error?.code !== 'PGRST204') return false;
  const message = [error.message, error.details, error.hint].filter(Boolean).join(' ');
  return /schema cache/i.test(message)
    && /\b(redeemed_by|redeemed_at|used_at)\b/i.test(message)
    && /activation_codes/i.test(message);
};

export const redeemActivationCode = async (
  supabase,
  { code, targetId, targetKind = 'booking_entity', actor, developerConfig, now = new Date() }
) => {
  if (!developerConfig) throw new Error('No se pudo verificar el modo seguro; el canje quedó bloqueado.');
  assertPlatformBillingAllowed(developerConfig);
  if (!actor?.id) throw new Error('No se pudo identificar al usuario que canjea el código.');
  if (!String(code || '').trim()) throw new Error('Ingresa un código de activación.');
  if (!targetId || !['tenant', 'booking_entity'].includes(targetKind)) {
    throw new Error('Selecciona una cuenta válida para aplicar la activación.');
  }

  const table = targetKind === 'tenant' ? 'tenants' : 'booking_entities';
  const { data: account, error: accountError } = await supabase
    .from(table)
    .select('*')
    .eq('id', targetId)
    .maybeSingle();
  if (accountError) throw accountError;
  if (!account) throw new Error('No se encontró la cuenta para aplicar la activación.');

  const { data: activationCode, error: codeError } = await supabase
    .from('activation_codes')
    .select('*')
    .eq('code', String(code).trim())
    .maybeSingle();
  if (codeError) throw codeError;
  if (!activationCode) throw new Error('El código de activación no existe.');
  if (activationCode.status !== 'available') throw new Error('El código de activación ya fue utilizado o no está disponible.');

  const currentTime = timestamp(now);
  if (currentTime === null) throw new Error('La fecha actual no es válida.');
  const days = Number(activationCode.days);
  if (!Number.isInteger(days) || days < 1) {
    throw new Error('El PIN no tiene una cantidad de días válida.');
  }
  const previousExpiry = account.subscription_expires_at || null;
  const nextExpiry = new Date(currentTime + days * DAY_MS).toISOString();
  const usedAt = new Date(currentTime).toISOString();
  const codeUpdate = (patch) => supabase
    .from('activation_codes')
    .update(patch)
    .eq('id', activationCode.id)
    .eq('status', 'available')
    .select('*')
    .maybeSingle();
  let auditColumnsAvailable = true;
  let { data: usedCode, error: redeemError } = await codeUpdate({
    status: 'used',
    redeemed_by: actor.id,
    redeemed_at: usedAt,
    used_at: usedAt
  });
  if (isMissingActivationAuditColumn(redeemError)) {
    auditColumnsAvailable = false;
    ({ data: usedCode, error: redeemError } = await codeUpdate({ status: 'used' }));
  }
  if (redeemError) throw redeemError;
  if (!usedCode) throw new Error('El código acaba de ser canjeado por otra sesión.');

  const { data: updatedAccount, error: accountUpdateError } = await supabase
    .from(table)
    .update({ subscription_expires_at: nextExpiry })
    .eq('id', targetId)
    .select('*')
    .maybeSingle();
  if (accountUpdateError || !updatedAccount) {
    try {
      await releaseActivationCode(supabase, activationCode.id, actor.id, auditColumnsAvailable);
    } catch (rollbackError) {
      throw new Error(`No se pudo aplicar la activación (${accountUpdateError?.message || 'cuenta no encontrada'}) ni liberar el código: ${rollbackError.message}`);
    }
    if (accountUpdateError) throw accountUpdateError;
    throw new Error('No se encontró la cuenta para actualizar su vencimiento.');
  }

  try {
    await writeAuditLog(supabase, {
      tenantId: targetKind === 'tenant' ? targetId : account.tenant_id,
      actor,
      actionType: 'activation_code_redeemed',
      details: {
        activation_code_id: activationCode.id,
        target_kind: targetKind,
        target_id: targetId,
        days_added: days,
        subscription_expires_at: { before: previousExpiry, after: nextExpiry }
      }
    });
  } catch (auditError) {
    try {
      const rollback = await supabase
        .from(table)
        .update({ subscription_expires_at: previousExpiry })
        .eq('id', targetId)
        .eq('subscription_expires_at', nextExpiry)
        .select('id')
        .maybeSingle();
      if (rollback.error) throw rollback.error;
      if (!rollback.data) throw new Error('La cuenta cambió antes de revertir la fecha.');
      await releaseActivationCode(supabase, activationCode.id, actor.id, auditColumnsAvailable);
    } catch (rollbackError) {
      throw new Error(`No se pudo registrar la auditoría (${auditError.message}) ni revertir el canje: ${rollbackError.message}`);
    }
    throw new Error(`No se pudo registrar el canje en auditoría; la activación se revirtió: ${auditError.message}`);
  }

  return { code: usedCode, account: updatedAccount, days, subscriptionExpiresAt: nextExpiry };
};

export const assignOrTransferDeveloperOwnership = async (
  supabase,
  { targetUserId, targetEmail, transfer = false, actor, developerConfig }
) => {
  if (!targetUserId || !String(targetEmail || '').trim()) {
    throw new Error('Indica el identificador de perfil y el correo del co-desarrollador.');
  }
  const normalizedEmail = String(targetEmail).trim().toLowerCase();
  const { data: targetProfile, error: profileError } = await supabase
    .from('user_profiles')
    .select('id,is_co_developer')
    .eq('id', targetUserId)
    .maybeSingle();
  if (profileError) throw profileError;
  if (!targetProfile) throw new Error('No se encontró el perfil de usuario indicado.');

  if (transfer) {
    await updateDeveloperConfig(supabase, developerConfig, { successor_email: normalizedEmail });
    const { error: revokeError } = await supabase
      .from('user_profiles')
      .update({ is_co_developer: false })
      .eq('is_co_developer', true)
      .neq('id', targetUserId);
    if (revokeError) throw revokeError;
  }

  const updatedProfile = requireResult(
    await supabase
      .from('user_profiles')
      .update({ is_co_developer: true })
      .eq('id', targetUserId)
      .select('id,is_co_developer')
      .maybeSingle(),
    'No se encontró el perfil para asignar la titularidad.'
  );

  await writeAuditLog(supabase, {
    actor: actor || {},
    actionType: transfer ? 'developer_successor_transferred' : 'developer_co_developer_assigned',
    details: {
      target_user_id: targetUserId,
      successor_email: normalizedEmail,
      transfer
    }
  });
  return { profile: updatedProfile, successorEmail: transfer ? normalizedEmail : developerConfig?.successor_email || null };
};
