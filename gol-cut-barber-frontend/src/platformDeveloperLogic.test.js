import {
  assignOrTransferDeveloperOwnership,
  checkDeveloperHeartbeat,
  createActivationCode,
  evaluateAutoSubscriptionLock,
  isDeveloperAccount,
  isPlatformNoticeForAudience,
  loadActivationCodeRevenue,
  redeemActivationCode
} from './platformDeveloperLogic';

const DAY_MS = 24 * 60 * 60 * 1000;

const queryBuilder = (result = { data: null, error: null }) => {
  const builder = {
    select: jest.fn(() => builder),
    update: jest.fn(() => builder),
    insert: jest.fn(() => Promise.resolve({ error: null })),
    eq: jest.fn(() => builder),
    neq: jest.fn(() => builder),
    limit: jest.fn(() => builder),
    range: jest.fn(() => builder),
    single: jest.fn(() => Promise.resolve(result)),
    maybeSingle: jest.fn(() => Promise.resolve(result))
  };
  return builder;
};

test('auto subscription lock uses only its own flag, exemption and strict grace boundary', () => {
  const expiration = new Date('2026-01-01T00:00:00.000Z');
  const graceEnd = expiration.getTime() + 3 * DAY_MS;
  const config = { auto_billing_enabled: true, grace_days: 3 };

  expect(evaluateAutoSubscriptionLock(
    { subscription_expires_at: expiration.toISOString() },
    config,
    graceEnd
  )).toBe(false);
  expect(evaluateAutoSubscriptionLock(
    { subscription_expires_at: expiration.toISOString() },
    config,
    graceEnd + 1
  )).toBe(true);
  expect(evaluateAutoSubscriptionLock(
    { subscription_expires_at: expiration.toISOString(), auto_expiration_exempt: true },
    config,
    graceEnd + 1
  )).toBe(false);
  expect(evaluateAutoSubscriptionLock(
    {
      subscription_expires_at: expiration.toISOString(),
      expires_at: new Date(graceEnd + DAY_MS).toISOString()
    },
    config,
    graceEnd + 1
  )).toBe(false);
  expect(evaluateAutoSubscriptionLock(
    {
      subscription_expires_at: expiration.toISOString(),
      is_indefinite: true
    },
    config,
    graceEnd + 1
  )).toBe(false);
  expect(evaluateAutoSubscriptionLock(
    { subscription_expires_at: expiration.toISOString(), out_of_hours_paused: true },
    { auto_billing_enabled: false },
    graceEnd + 1
  )).toBe(false);
});

test('developer entry records a heartbeat and clears safe mode; inactivity enables safe mode for others', async () => {
  const config = {
    id: 1,
    dev_heartbeat_enabled: true,
    dev_inactivity_days: 10,
    dev_last_seen_at: '2026-01-01T00:00:00.000Z',
    dev_safe_mode_triggered: true
  };
  const heartbeatUpdate = queryBuilder({ data: { ...config, dev_safe_mode_triggered: false }, error: null });
  const configUpdate = queryBuilder({ data: { ...config, dev_safe_mode_triggered: true }, error: null });
  const supabase = { from: jest.fn().mockReturnValueOnce(heartbeatUpdate).mockReturnValueOnce(configUpdate) };

  const developerResult = await checkDeveloperHeartbeat(
    supabase,
    config,
    { role: 'developer' },
    'dev@example.com',
    new Date('2026-01-02T00:00:00.000Z')
  );
  expect(developerResult.safeMode).toBe(false);
  expect(heartbeatUpdate.update).toHaveBeenCalledWith({
    dev_last_seen_at: '2026-01-02T00:00:00.000Z',
    dev_safe_mode_triggered: false
  });

  const staleResult = await checkDeveloperHeartbeat(
    supabase,
    { ...config, dev_safe_mode_triggered: false },
    { role: 'admin' },
    'admin@example.com',
    new Date('2026-01-12T00:00:00.001Z')
  );
  expect(staleResult.safeMode).toBe(true);
  expect(configUpdate.update).toHaveBeenCalledWith({ dev_safe_mode_triggered: true });
});

test('co-developer and successor email both identify developer accounts', () => {
  const config = { successor_email: 'next@example.com' };
  expect(isDeveloperAccount({ is_co_developer: true }, 'co@example.com', config)).toBe(true);
  expect(isDeveloperAccount({ role: 'admin' }, 'NEXT@example.com', config)).toBe(true);
  expect(isDeveloperAccount({ role: 'admin' }, 'other@example.com', config)).toBe(false);
});

test('platform notices recognize all audience and barbershop scope aliases', () => {
  expect(isPlatformNoticeForAudience({ scope: 'all' })).toBe(true);
  expect(isPlatformNoticeForAudience({
    target_scope: 'tenant',
    target_id: 'shop-1'
  }, { tenantId: 'shop-1' })).toBe(true);
  expect(isPlatformNoticeForAudience({
    scope: 'barbershop',
    target_tenant_id: 'shop-1'
  }, { tenantId: 'shop-1' })).toBe(true);
});

test('platform notices match user and barber targets by id, user id, or normalized identity', () => {
  const audience = {
    userId: 'auth-user-1',
    barberId: 'barber-1',
    barberUserId: 'linked-user-1',
    barberUsername: 'CortePro',
    barberName: 'José Álvarez'
  };

  expect(isPlatformNoticeForAudience({
    scope: 'specific_user',
    target_user_id: 'auth-user-1'
  }, audience)).toBe(true);
  expect(isPlatformNoticeForAudience({
    target_scope: 'barber',
    target_id: 'barber-1'
  }, audience)).toBe(true);
  expect(isPlatformNoticeForAudience({
    scope: 'barber',
    target_user_id: 'cortepro'
  }, audience)).toBe(true);
  expect(isPlatformNoticeForAudience({
    scope: 'barber',
    target_id: 'jose alvarez'
  }, audience)).toBe(true);
  expect(isPlatformNoticeForAudience({
    scope: 'barber',
    target_id: 'other-barber'
  }, audience)).toBe(false);
});

test('activation redemption is refused in safe mode without touching Supabase', async () => {
  const supabase = { from: jest.fn() };
  await expect(redeemActivationCode(supabase, {
    code: 'PIN-1',
    targetId: 'shop-1',
    actor: { id: 'user-1' },
    developerConfig: { dev_safe_mode_triggered: true }
  })).rejects.toThrow(/modo seguro/i);
  expect(supabase.from).not.toHaveBeenCalled();
});

test('activation redemption resets the expiry from now, marks the PIN used and records audit', async () => {
  const accountRead = queryBuilder({
    data: { id: 'shop-1', tenant_id: 'shop-1', subscription_expires_at: '2026-02-01T00:00:00.000Z' },
    error: null
  });
  const codeRead = queryBuilder({
    data: { id: 'pin-row', code: 'PIN-1', days: 60, status: 'available' },
    error: null
  });
  const codeUpdate = queryBuilder({ data: { id: 'pin-row', status: 'used' }, error: null });
  const accountUpdate = queryBuilder({
    data: { id: 'shop-1', subscription_expires_at: '2026-03-03T00:00:00.000Z' },
    error: null
  });
  const auditInsert = queryBuilder();
  const supabase = {
    from: jest.fn()
      .mockReturnValueOnce(accountRead)
      .mockReturnValueOnce(codeRead)
      .mockReturnValueOnce(codeUpdate)
      .mockReturnValueOnce(accountUpdate)
      .mockReturnValueOnce(auditInsert)
  };

  const result = await redeemActivationCode(supabase, {
    code: 'PIN-1',
    targetId: 'shop-1',
    targetKind: 'tenant',
    actor: { id: 'developer-1', display_name: 'Dev' },
    developerConfig: { dev_safe_mode_triggered: false },
    now: new Date('2026-01-02T00:00:00.000Z')
  });

  expect(codeUpdate.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'used', redeemed_by: 'developer-1' }));
  expect(accountUpdate.update).toHaveBeenCalledWith({ subscription_expires_at: '2026-03-03T00:00:00.000Z' });
  expect(auditInsert.insert).toHaveBeenCalledWith(expect.objectContaining({
    action_type: 'activation_code_redeemed',
    tenant_id: 'shop-1'
  }));
  expect(result.days).toBe(60);
});

test('activation redemption retries without optional audit columns missing from schema cache', async () => {
  const accountRead = queryBuilder({
    data: { id: 'shop-1', tenant_id: 'shop-1', subscription_expires_at: null },
    error: null
  });
  const codeRead = queryBuilder({
    data: { id: 'pin-row', code: 'PIN-1', days: 30, status: 'available' },
    error: null
  });
  const codeUpdateWithAudit = queryBuilder({
    data: null,
    error: {
      code: 'PGRST204',
      message: "Could not find the 'redeemed_by' column of 'activation_codes' in the schema cache"
    }
  });
  const codeUpdateWithoutAudit = queryBuilder({ data: { id: 'pin-row', status: 'used' }, error: null });
  const accountUpdate = queryBuilder({
    data: { id: 'shop-1', subscription_expires_at: '2026-02-01T00:00:00.000Z' },
    error: null
  });
  const auditInsert = queryBuilder();
  const supabase = {
    from: jest.fn()
      .mockReturnValueOnce(accountRead)
      .mockReturnValueOnce(codeRead)
      .mockReturnValueOnce(codeUpdateWithAudit)
      .mockReturnValueOnce(codeUpdateWithoutAudit)
      .mockReturnValueOnce(accountUpdate)
      .mockReturnValueOnce(auditInsert)
  };

  const result = await redeemActivationCode(supabase, {
    code: 'PIN-1',
    targetId: 'shop-1',
    targetKind: 'tenant',
    actor: { id: 'developer-1', display_name: 'Dev' },
    developerConfig: { dev_safe_mode_triggered: false },
    now: new Date('2026-01-02T00:00:00.000Z')
  });

  expect(codeUpdateWithAudit.update).toHaveBeenCalledWith(expect.objectContaining({
    status: 'used',
    redeemed_by: 'developer-1'
  }));
  expect(codeUpdateWithoutAudit.update).toHaveBeenCalledWith({ status: 'used' });
  expect(accountUpdate.update).toHaveBeenCalledWith({ subscription_expires_at: '2026-02-01T00:00:00.000Z' });
  expect(result.code.status).toBe('used');
  expect(result.days).toBe(30);
});

test('activation PIN generation persists selected duration, plan type and COP price', async () => {
  const activationBuilder = {
    insert: jest.fn(() => activationBuilder),
    select: jest.fn(() => activationBuilder),
    single: jest.fn(() => Promise.resolve({
      data: { id: 'pin-row', code: 'GCB-TEST', days: 90, plan_type: 'independent', price_cop: 45000 },
      error: null
    }))
  };
  const supabase = { from: jest.fn(() => activationBuilder) };
  const previousCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: {
    getRandomValues: bytes => {
      bytes.fill(1);
      return bytes;
    }
    }
  });

  let result;
  try {
    result = await createActivationCode(supabase, {
    days: 90,
    planType: 'independent',
    priceCop: 45000
    });

    expect(activationBuilder.insert).toHaveBeenCalledWith(expect.objectContaining({
    status: 'available',
    days: 90,
    plan_type: 'independent',
    price_cop: 45000
    }));
    expect(result.days).toBe(90);
  } finally {
    if (previousCrypto) Object.defineProperty(globalThis, 'crypto', previousCrypto);
    else delete globalThis.crypto;
  }
});

test('SaaS revenue totals used activation codes by plan and ignores available pins', async () => {
  const builder = {
    select: jest.fn(() => builder),
    eq: jest.fn(() => builder),
    range: jest.fn(() => Promise.resolve({
      data: [
        { plan_type: 'independent', price_cop: 25000 },
        { plan_type: 'shop', price_cop: 80000 }
      ],
      error: null
    }))
  };
  const supabase = { from: jest.fn(() => builder) };

  await expect(loadActivationCodeRevenue(supabase)).resolves.toEqual({
    independent: 25000,
    shop: 80000,
    total: 105000
  });
  expect(builder.eq).toHaveBeenCalledWith('status', 'used');
});

test('developer successor transfer updates the profile flag and audit trail', async () => {
  const profileRead = queryBuilder({ data: { id: 'user-2', is_co_developer: false }, error: null });
  const configUpdate = queryBuilder({ data: { id: 1, successor_email: 'next@example.com' }, error: null });
  const oldProfilesUpdate = queryBuilder();
  const profileUpdate = queryBuilder({ data: { id: 'user-2', is_co_developer: true }, error: null });
  const auditInsert = queryBuilder();
  const supabase = {
    from: jest.fn()
      .mockReturnValueOnce(profileRead)
      .mockReturnValueOnce(configUpdate)
      .mockReturnValueOnce(oldProfilesUpdate)
      .mockReturnValueOnce(profileUpdate)
      .mockReturnValueOnce(auditInsert)
  };

  const result = await assignOrTransferDeveloperOwnership(supabase, {
    targetUserId: 'user-2',
    targetEmail: 'Next@example.com',
    transfer: true,
    actor: { id: 'developer-1', role: 'developer' },
    developerConfig: { id: 1, successor_email: 'old@example.com' }
  });

  expect(configUpdate.update).toHaveBeenCalledWith({ successor_email: 'next@example.com' });
  expect(oldProfilesUpdate.update).toHaveBeenCalledWith({ is_co_developer: false });
  expect(profileUpdate.update).toHaveBeenCalledWith({ is_co_developer: true });
  expect(result.successorEmail).toBe('next@example.com');
});
